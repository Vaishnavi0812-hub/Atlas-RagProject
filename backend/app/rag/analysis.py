"""Query understanding and entity linking for graph retrieval."""

import time
import uuid

from pydantic import BaseModel, Field

from app.ai.llm import LLMError, LLMProvider, LLMUsage
from app.db.neo4j import get_neo4j_driver
from app.graph.resolution import match_score, normalize_name
from app.graph.schema import EntityType, RelationType, type_group
from app.rag.types import EntityHit, Step


class MentionedEntity(BaseModel):
    name: str = Field(description="An entity named in the question, as written (e.g. 'Vendor Alpha').")
    type: EntityType | None = None


class QueryAnalysis(BaseModel):
    standalone_question: str = Field(
        description="The question rewritten to stand alone, resolving pronouns using the conversation."
    )
    entities: list[MentionedEntity] = Field(default_factory=list)
    target_types: list[EntityType] = Field(
        default_factory=list, description="Entity types the question asks about (e.g. Project, Contract)."
    )
    relation_types: list[RelationType] = Field(
        default_factory=list, description="Relationship types likely needed to answer."
    )


ANALYSIS_SYSTEM = f"""You analyse questions about a company's documents for a knowledge-graph search.
Return:
- standalone_question: the question rewritten to be self-contained using the conversation
  history (resolve "it", "they", "those projects"). If already standalone, repeat it.
- entities: the specific named things in the question (companies, products, contracts,
  projects, regulations, people…). Not generic words like "projects" or "suppliers".
- target_types: which entity types the answer is about. Choose from: {", ".join(t.value for t in EntityType)}.
- relation_types: relationships likely on the path to the answer. Choose from:
  {", ".join(r.value for r in RelationType)}.
Do not answer the question."""


def analysis_prompt(question: str, history: list[tuple[str, str]]) -> str:
    parts = []
    if history:
        parts.append("CONVERSATION SO FAR:")
        for q, a in history:
            parts.append(f"User: {q}\nAssistant: {a[:600]}")
        parts.append("")
    parts.append(f"QUESTION: {question}")
    return "\n".join(parts)


async def analyse_question(
    llm: LLMProvider, question: str, history: list[tuple[str, str]]
) -> tuple[QueryAnalysis, LLMUsage | None, Step]:
    started = time.perf_counter()
    try:
        result = await llm.generate_structured(
            system=ANALYSIS_SYSTEM, prompt=analysis_prompt(question, history), schema=QueryAnalysis
        )
        analysis, usage = result.value, result.usage
        detail = (
            f"{len(analysis.entities)} named entit{'y' if len(analysis.entities) == 1 else 'ies'}"
            + (f" · looking for {', '.join(t.value for t in analysis.target_types)}" if analysis.target_types else "")
        )
    except LLMError:
        # Degrade gracefully: graph linking still works from the raw text.
        analysis, usage = QueryAnalysis(standalone_question=question), None
        detail = "Model unavailable; using direct name matching"
    return analysis, usage, Step("analyse", "Query understanding", detail, round((time.perf_counter() - started) * 1000))


async def link_entities(
    workspace_id: uuid.UUID, question: str, analysis: QueryAnalysis, limit: int = 6
) -> tuple[list[EntityHit], Step]:
    """Map names in the question to graph entities.

    Two complementary signals: (1) names the analysis extracted, matched with
    the same normalisation used for entity resolution; (2) any entity whose
    name or alias appears verbatim in the question, which catches what the
    model missed and works even if the model call failed.
    """
    started = time.perf_counter()
    async with get_neo4j_driver().session() as session:
        result = await session.run(
            "MATCH (e:Entity {workspace_id: $ws}) "
            "RETURN e.id AS id, e.name AS name, e.type AS type, e.names_normalized AS names, "
            "COUNT { (e)--() } AS degree",
            ws=str(workspace_id),
        )
        entities = [r async for r in result]

    question_norm = f" {normalize_name(question)} "
    hits: dict[str, tuple[float, EntityHit]] = {}

    def offer(score: float, record, phrase: str) -> None:
        current = hits.get(record["id"])
        if current is None or score > current[0]:
            hits[record["id"]] = (
                score,
                EntityHit(id=record["id"], name=record["name"], type=record["type"], matched_from=phrase),
            )

    for mention in analysis.entities:
        names = {normalize_name(mention.name)}
        for record in entities:
            group = type_group(record["type"])
            if mention.type is not None and type_group(mention.type) != group:
                continue
            score = match_score(names, set(record["names"] or []) | {normalize_name(record["name"])}, group)
            if score >= 0.85:
                offer(score + min(record["degree"], 20) / 1000, record, mention.name)

    for record in entities:
        for name in set(record["names"] or []) | {normalize_name(record["name"])}:
            # Whole-phrase match of a specific (multi-character) name.
            if len(name) >= 4 and f" {name} " in question_norm:
                offer(0.9 + len(name) / 1000, record, name)

    ranked = sorted(hits.values(), key=lambda x: x[0], reverse=True)[:limit]
    linked = [hit for _, hit in ranked]
    detail = ", ".join(f"{h.name} ({h.type})" for h in linked) if linked else "No entities in the question matched the graph"
    return linked, Step("link", "Entity linking", detail, round((time.perf_counter() - started) * 1000))
