"""A deterministic stand-in for the extraction LLM.

It "extracts" a fixed vocabulary of entities and relationships whenever they
appear in the chunk text, quoting the real sentence as evidence. That lets the
whole graph pipeline (grounding, resolution, Neo4j projection, provenance,
deletion) be tested without network calls.
"""

import re
from dataclasses import dataclass, field

from app.ai.llm import LLMError, LLMProvider, LLMUsage, StructuredResult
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

    async def generate_structured(self, *, system, prompt, schema, temperature=0.0):
        if self.fail_all:
            raise LLMError("Gemini is unavailable right now (fake). Try again shortly.")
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
