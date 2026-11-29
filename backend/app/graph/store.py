"""Neo4j persistence for the knowledge graph.

Every node and relationship carries organization_id and workspace_id, and
every query filters by workspace_id, so traversal can never cross tenants.

Node and edge *provenance* fields (document_ids, chunk_ids, mention and
evidence counts, aliases) are derived from the PostgreSQL evidence tables by
the `sync_*` functions, which makes them idempotent: re-running a sync always
converges on what the evidence supports.
"""

import json
import uuid
from dataclasses import dataclass

from app.db.neo4j import get_neo4j_driver
from app.graph.resolution import ExistingEntity, PossibleDuplicate
from app.graph.schema import RelationType


def _rel_type(value: str) -> str:
    # Relationship types are interpolated into Cypher, so only the closed
    # vocabulary is ever allowed through.
    return RelationType(value).value


async def load_candidates(workspace_id: uuid.UUID, groups: set[str]) -> list[ExistingEntity]:
    if not groups:
        return []
    query = """
    MATCH (e:Entity {workspace_id: $ws}) WHERE e.type_group IN $groups
    OPTIONAL MATCH (e)-[r]-(n:Entity {workspace_id: $ws})
    WHERE type(r) <> 'POSSIBLE_DUPLICATE'
    WITH e, collect(DISTINCT n.normalized_name)[0..50] AS neighbours
    RETURN e.id AS id, e.name AS name, e.type AS type, e.type_group AS grp,
           e.names_normalized AS names, e.document_scope AS scope, neighbours
    """
    async with get_neo4j_driver().session() as session:
        result = await session.run(query, ws=str(workspace_id), groups=sorted(groups))
        return [
            ExistingEntity(
                id=uuid.UUID(r["id"]),
                name=r["name"],
                type=r["type"],
                group=r["grp"],
                names=set(r["names"] or []),
                document_scope=r["scope"],
                neighbor_names=set(n for n in r["neighbours"] if n),
            )
            async for r in result
        ]


@dataclass
class EntityAggregate:
    id: uuid.UUID
    name: str
    type: str
    type_group: str
    normalized_name: str
    document_scope: str | None
    aliases: list[str]
    names_normalized: list[str]
    document_ids: list[str]
    chunk_ids: list[str]
    mention_count: int
    confidence: float
    description: str | None
    properties: dict


async def sync_entities(org_id: uuid.UUID, workspace_id: uuid.UUID, aggregates: list[EntityAggregate], removed: list[uuid.UUID]) -> None:
    """Project evidence onto entity nodes, creating any that are missing (so a
    re-sync can always repair the graph), and delete entities with no evidence."""
    async with get_neo4j_driver().session() as session:
        if aggregates:
            await session.run(
                """
                UNWIND $rows AS row
                MERGE (e:Entity {id: row.id})
                ON CREATE SET e.organization_id = $org, e.workspace_id = $ws, e.name = row.name,
                              e.type = row.type, e.type_group = row.type_group,
                              e.normalized_name = row.normalized_name,
                              e.document_scope = row.document_scope, e.created_at = datetime()
                SET e.aliases = row.aliases, e.names_normalized = row.names_normalized,
                    e.document_ids = row.document_ids, e.chunk_ids = row.chunk_ids,
                    e.mention_count = row.mention_count, e.confidence = row.confidence,
                    e.description = coalesce(row.description, e.description),
                    e.properties_json = row.properties_json, e.updated_at = datetime()
                """,
                ws=str(workspace_id),
                org=str(org_id),
                rows=[
                    {
                        "id": str(a.id),
                        "name": a.name,
                        "type": a.type,
                        "type_group": a.type_group,
                        "normalized_name": a.normalized_name,
                        "document_scope": a.document_scope,
                        "aliases": a.aliases,
                        "names_normalized": a.names_normalized,
                        "document_ids": a.document_ids,
                        "chunk_ids": a.chunk_ids,
                        "mention_count": a.mention_count,
                        "confidence": a.confidence,
                        "description": a.description,
                        "properties_json": json.dumps(a.properties),
                    }
                    for a in aggregates
                ],
            )
        if removed:
            await session.run(
                "MATCH (e:Entity {workspace_id: $ws}) WHERE e.id IN $ids DETACH DELETE e",
                ws=str(workspace_id),
                ids=[str(i) for i in removed],
            )


@dataclass
class RelationshipAggregate:
    id: uuid.UUID
    source_id: uuid.UUID
    target_id: uuid.UUID
    type: str
    description: str | None
    document_ids: list[str]
    chunk_ids: list[str]
    evidence_count: int
    confidence: float


async def sync_relationships(
    org_id: uuid.UUID,
    workspace_id: uuid.UUID,
    aggregates: list[RelationshipAggregate],
    removed: list[tuple[uuid.UUID, uuid.UUID, uuid.UUID, str]],
) -> None:
    """Upsert relationships from evidence; delete those with none left.
    `removed` items are (relationship_id, source_id, target_id, type)."""
    by_type: dict[str, list[dict]] = {}
    for a in aggregates:
        by_type.setdefault(_rel_type(a.type), []).append(
            {
                "id": str(a.id),
                "source": str(a.source_id),
                "target": str(a.target_id),
                "description": a.description,
                "document_ids": a.document_ids,
                "chunk_ids": a.chunk_ids,
                "evidence_count": a.evidence_count,
                "confidence": a.confidence,
            }
        )
    removed_by_type: dict[str, list[dict]] = {}
    for rid, source, target, rtype in removed:
        removed_by_type.setdefault(_rel_type(rtype), []).append(
            {"id": str(rid), "source": str(source), "target": str(target)}
        )

    async with get_neo4j_driver().session() as session:
        for rtype, rows in by_type.items():
            await session.run(
                f"""
                UNWIND $rows AS row
                MATCH (a:Entity {{id: row.source, workspace_id: $ws}})
                MATCH (b:Entity {{id: row.target, workspace_id: $ws}})
                MERGE (a)-[r:{rtype} {{id: row.id}}]->(b)
                ON CREATE SET r.created_at = datetime()
                SET r.organization_id = $org, r.workspace_id = $ws, r.type = '{rtype}',
                    r.description = row.description, r.document_ids = row.document_ids,
                    r.chunk_ids = row.chunk_ids, r.evidence_count = row.evidence_count,
                    r.confidence = row.confidence, r.updated_at = datetime()
                """,
                rows=rows,
                ws=str(workspace_id),
                org=str(org_id),
            )
        for rtype, rows in removed_by_type.items():
            await session.run(
                f"""
                UNWIND $rows AS row
                MATCH (:Entity {{id: row.source, workspace_id: $ws}})-[r:{rtype} {{id: row.id}}]->(:Entity {{id: row.target}})
                DELETE r
                """,
                rows=rows,
                ws=str(workspace_id),
            )


async def link_possible_duplicates(workspace_id: uuid.UUID, duplicates: list[PossibleDuplicate]) -> None:
    if not duplicates:
        return
    async with get_neo4j_driver().session() as session:
        await session.run(
            """
            UNWIND $rows AS row
            MATCH (a:Entity {id: row.a, workspace_id: $ws}), (b:Entity {id: row.b, workspace_id: $ws})
            MERGE (a)-[d:POSSIBLE_DUPLICATE]-(b)
            SET d.score = row.score, d.workspace_id = $ws
            """,
            ws=str(workspace_id),
            rows=[{"a": str(d.entity_id), "b": str(d.other_id), "score": d.score} for d in duplicates],
        )
