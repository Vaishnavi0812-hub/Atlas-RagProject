"""A deterministic stand-in for the extraction LLM.

It "extracts" a fixed vocabulary of entities and relationships whenever they
appear in the chunk text, quoting the real sentence as evidence. That lets the
whole graph pipeline (grounding, resolution, Neo4j projection, provenance,
deletion) be tested without network calls.
"""

import re
from dataclasses import dataclass, field

from app.ai.llm import LLMError, LLMProvider, LLMUsage, StreamChunk, StructuredResult
from app.graph.schema import ChunkExtraction, ExtractedEntity, ExtractedProperty, ExtractedRelationship

# name, type, aliases, properties
ENTITIES = [
    ("Vendor Alpha Components Ltd.", "Vendor", ["Vendor Alpha"], {}),
    ("HX-200", "Component", [], {}),
    ("HX-300", "Component", [], {}),
    ("Product X", "Product", [], {}),
    ("Project Delta", "Project", [], {}),
    ("Project Orion", "Project", [], {}),
    ("Contract 123", "Contract", [], {}),
    ("31 December 2026", "Date", [], {"iso_date": "2026-12-31"}),
    ("Northwind Logistics Inc.", "Company", ["Northwind"], {}),
]
# source, type, target, phrase that must appear in the chunk
RELATIONSHIPS = [
    ("Vendor Alpha Components Ltd.", "SUPPLIES", "HX-200", "supplies the HX-200"),
    ("HX-200", "PART_OF", "Product X", "HX-200 is part of Product X"),
    ("Project Delta", "USES", "Product X", "Product X is used in Project Delta"),
    ("Project Orion", "USES", "Product X", "Product X is used in Project Orion"),
    ("Project Delta", "GOVERNED_BY", "Contract 123", "Project Delta is governed by Contract 123"),
    ("Contract 123", "EXPIRES_ON", "31 December 2026", "Contract 123 expires on 31 December 2026"),
]


def _sentence_with(text: str, phrase: str) -> str:
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        if phrase.lower() in sentence.lower():
            return sentence.strip()
    return phrase


@dataclass
class FakeExtractionLLM(LLMProvider):
    name: str = "fake"
    model: str = "fake-extractor"
    fail_all: bool = False
    fabricate: bool = False
    calls: list[str] = field(default_factory=list)

    fail_answers: bool = False
    answers: int = 0

    async def stream_text(self, *, system, prompt, temperature=0.2):
        """Deterministic 'answer': cites the first two sources and echoes the
        graph facts it was given, so tests can inspect what reached the model."""
        if self.fail_answers:
            raise LLMError("Gemini is unavailable right now (fake). Try again shortly.")
        self.answers += 1
        sources = len(re.findall(r"^\[(\d+)\] ", prompt, flags=re.MULTILINE))
        cites = "".join(f"[{i}]" for i in range(1, min(sources, 2) + 1))
        yield StreamChunk(text=f"Based on the documents {cites}. ")
        for line in prompt.splitlines():
            if line.startswith("- ") and "—" in line:
                yield StreamChunk(text=f"\n{line}")
        yield StreamChunk(usage=LLMUsage(model="fake-answer", input_tokens=len(prompt) // 4, output_tokens=30, latency_ms=1))

    async def generate_structured(self, *, system, prompt, schema, temperature=0.0):
        if self.fail_all:
            raise LLMError("Gemini is unavailable right now (fake). Try again shortly.")
        if schema.__name__ == "QueryAnalysis":
            return self._analyse(prompt, schema)
        if schema.__name__ == "JudgeVerdict":
            # Deterministic judge: each answer line is a claim, supported if it
            # names something present in the sources.
            sources_text = prompt.split("SOURCES:", 1)[-1].split("ANSWER:", 1)[0].lower()
            answer = prompt.split("ANSWER:", 1)[-1]
            claims = [line.strip("- ").strip() for line in answer.splitlines() if line.strip()]
            value = schema.model_validate({
                "claims": [{"claim": c, "supported": any(w.lower() in sources_text for w in re.findall(r"[A-Z][\w-]+ \w+", c)) or "Based on" in c} for c in claims],
                "answer_relevance": 0.9,
                "correctness": 0.8 if "EXPECTED ANSWER" in prompt else None,
                "relevant_sources": [1],
                "rationale": "Fake judge verdict.",
            })
            return StructuredResult(value=value, usage=LLMUsage(model=self.model, input_tokens=60, output_tokens=25))
        if schema.__name__ == "FollowUps":
            value = schema(questions=["What does Contract 123 cover?", "Who supplies the HX-200?"])
            return StructuredResult(value=value, usage=LLMUsage(model=self.model, input_tokens=20, output_tokens=10))
        text = prompt.split('"""')[1] if '"""' in prompt else prompt
        self.calls.append(text)
        entities = []
        present = set()
        for name, etype, aliases, props in ENTITIES:
            surface = next((n for n in [name, *aliases] if n.lower() in text.lower()), None)
            if surface is None:
                continue
            present.add(name)
            entities.append(
                ExtractedEntity(
                    name=surface,
                    type=etype,
                    description=f"{name} as described in the text.",
                    aliases=[a for a in [name, *aliases] if a != surface and a.lower() in text.lower()],
                    properties=[ExtractedProperty(key=k, value=v) for k, v in props.items()],
                    evidence=_sentence_with(text, surface),
                    confidence=0.95,
                )
            )
        surface_of = {e.name: e.name for e in entities}
        for e in entities:
            for name, _, aliases, _ in ENTITIES:
                if e.name in [name, *aliases]:
                    surface_of[name] = e.name
        relationships = []
        for source, rtype, target, phrase in RELATIONSHIPS:
            if source in present and target in present and phrase.lower() in text.lower():
                relationships.append(
                    ExtractedRelationship(
                        source=surface_of[source],
                        target=surface_of[target],
                        type=rtype,
                        description=phrase,
                        evidence=_sentence_with(text, phrase),
                        confidence=0.9,
                    )
                )
        if self.fabricate:
            # A claim the text does not support: must be dropped by grounding.
            relationships.append(
                ExtractedRelationship(
                    source=entities[0].name if entities else "X",
                    target=entities[-1].name if entities else "Y",
                    type="DEPENDS_ON",
                    description="invented",
                    evidence="This sentence does not appear anywhere in the document at all.",
                    confidence=0.99,
                )
            )
        value = schema.model_validate(ChunkExtraction(entities=entities, relationships=relationships).model_dump())
        return StructuredResult(value=value, usage=LLMUsage(model=self.model, input_tokens=100, output_tokens=40, latency_ms=1))

    def _analyse(self, prompt: str, schema):
        question = prompt.split("QUESTION:", 1)[-1].strip()
        standalone = question
        # Resolve a follow-up reference using the conversation, like the real model.
        if "CONVERSATION SO FAR" in prompt and "that contract" in question.lower():
            standalone = re.sub(r"(?i)that contract", "Contract 123", question)
        entities = [
            {"name": n, "type": t}
            for n, t, aliases, _ in ENTITIES
            if any(x.lower() in standalone.lower() for x in [n, *aliases])
        ]
        targets = ["Project", "Contract"] if "project" in standalone.lower() else []
        value = schema.model_validate(
            {"standalone_question": standalone, "entities": entities, "target_types": targets, "relation_types": ["SUPPLIES", "USES"]}
        )
        return StructuredResult(value=value, usage=LLMUsage(model=self.model, input_tokens=50, output_tokens=20))
