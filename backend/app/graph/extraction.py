"""LLM entity & relationship extraction for one chunk, with grounding checks.

The model is asked for structured JSON (validated by Pydantic). Its output is
then *grounded*: every entity and relationship must quote evidence that
actually appears in the chunk. Ungrounded items are dropped and weakly
grounded ones are down-weighted, so the graph never contains facts the
source text doesn't state.
"""

import re
import unicodedata
from dataclasses import dataclass, field
from difflib import SequenceMatcher

from app.ai.llm import LLMProvider, LLMUsage
from app.core.config import settings
from app.graph.schema import (
    RELATION_DEFINITIONS,
    ChunkExtraction,
    EntityType,
    ExtractedEntity,
    ExtractedRelationship,
)

SYSTEM_PROMPT = f"""You extract a knowledge graph from enterprise business documents.

Return only facts that the provided text states explicitly. Never infer, guess or
use outside knowledge. If the text states no relationships, return an empty list.

ENTITY TYPES: {", ".join(t.value for t in EntityType)}.
- Use Vendor for an organization acting as a supplier; Company for other organizations.
- Component is a part that goes into a product (e.g. an actuator inside a unit).
- Date and FinancialFigure are literal values. Add properties: iso_date (YYYY-MM-DD)
  for dates; amount, currency and (if stated) period or unit for financial figures.
  Keep currencies and units exactly as written.
- Do not extract generic nouns ("the supplier", "units"), section titles, or
  people's roles without names.
- Name each entity by its fullest form in the text (e.g. "Vendor Alpha Components Ltd.").
  Put shorter forms and defined terms in aliases (e.g. "Vendor Alpha", "Supplier").
  When the text defines a role ("Northwind Logistics Inc. ("Buyer")"), use the real
  name as the entity and the role as an alias.

RELATIONSHIP TYPES (direction is source → target):
{chr(10).join(f"- {t.value}: {d}" for t, d in RELATION_DEFINITIONS.items())}
- source and target must be names that appear in your entities list.
- Prefer the most specific type; use ASSOCIATED_WITH only when nothing else fits.

EVIDENCE: copy the exact sentence (or clause) from the text, verbatim, max 300 characters.

CONFIDENCE (0–1): 0.9+ when stated plainly; 0.6–0.8 when stated but loosely worded;
below 0.6 when the text is ambiguous."""


def build_prompt(chunk_text: str, filename: str, title: str | None) -> str:
    header = f"Document: {filename}" + (f' (title: "{title}")' if title else "")
    return f"{header}\n\nTEXT:\n\"\"\"\n{chunk_text}\n\"\"\"\n\nExtract the entities and relationships."


# ---------------------------------------------------------------- grounding


def _norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).lower()
    text = re.sub(r"[\"'“”‘’`]", "", text)
    return " ".join(re.findall(r"[a-z0-9€$£%.,:/-]+", text))


def grounding_score(evidence: str, source: str) -> float:
    """1.0 if the evidence occurs verbatim (modulo whitespace/quotes/case);
    otherwise the best fuzzy match ratio against a same-length window."""
    ev, src = _norm(evidence), _norm(source)
    if not ev:
        return 0.0
    if ev in src:
        return 1.0
    # Slide a window of the evidence's length over the source (step by words).
    words = src.split(" ")
    span = len(ev.split(" "))
    best = 0.0
    for i in range(0, max(1, len(words) - span + 1)):
        window = " ".join(words[i : i + span])
        best = max(best, SequenceMatcher(None, ev, window).ratio())
        if best > 0.97:
            break
    return best


def mentioned(name: str, source: str) -> bool:
    n = _norm(name)
    return bool(n) and n in _norm(source)


@dataclass
class GroundedEntity:
    entity: ExtractedEntity
    confidence: float


@dataclass
class GroundedRelationship:
    relationship: ExtractedRelationship
    confidence: float


@dataclass
class ChunkGraph:
    entities: list[GroundedEntity] = field(default_factory=list)
    relationships: list[GroundedRelationship] = field(default_factory=list)
    dropped: int = 0


def ground(extraction: ChunkExtraction, chunk_text: str) -> ChunkGraph:
    result = ChunkGraph()
    min_conf = settings.extraction_min_confidence
    by_name: dict[str, GroundedEntity] = {}

    for entity in extraction.entities:
        if not entity.name:
            result.dropped += 1
            continue
        score = grounding_score(entity.evidence, chunk_text)
        named = mentioned(entity.name, chunk_text) or any(mentioned(a, chunk_text) for a in entity.aliases)
        if score < 0.75 or not named:
            result.dropped += 1
            continue
        confidence = entity.confidence * (1.0 if score >= 0.95 else 0.85)
        if confidence < min_conf:
            result.dropped += 1
            continue
        key = _norm(entity.name)
        existing = by_name.get(key)
        if existing is None or confidence > existing.confidence:
            by_name[key] = GroundedEntity(entity, confidence)
    result.entities = list(by_name.values())

    # Relationships may reference an entity by its name or one of its aliases.
    lookup: dict[str, str] = {}
    for g in result.entities:
        lookup[_norm(g.entity.name)] = g.entity.name
        for alias in g.entity.aliases:
            lookup.setdefault(_norm(alias), g.entity.name)

    seen: set[tuple[str, str, str]] = set()
    for rel in extraction.relationships:
        source = lookup.get(_norm(rel.source))
        target = lookup.get(_norm(rel.target))
        if not source or not target or source == target:
            result.dropped += 1
            continue
        score = grounding_score(rel.evidence, chunk_text)
        if score < 0.8:
            result.dropped += 1
            continue
        confidence = rel.confidence * (1.0 if score >= 0.95 else 0.85)
        key = (source, rel.type.value, target)
        if confidence < min_conf or key in seen:
            result.dropped += 1
            continue
        seen.add(key)
        result.relationships.append(
            GroundedRelationship(rel.model_copy(update={"source": source, "target": target}), confidence)
        )
    return result


async def extract_chunk(
    llm: LLMProvider, chunk_text: str, filename: str, title: str | None
) -> tuple[ChunkGraph, LLMUsage]:
    result = await llm.generate_structured(
        system=SYSTEM_PROMPT,
        prompt=build_prompt(chunk_text, filename, title),
        schema=ChunkExtraction,
    )
    return ground(result.value, chunk_text), result.usage
