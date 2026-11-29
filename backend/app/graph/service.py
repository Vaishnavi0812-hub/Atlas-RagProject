"""Builds, updates and removes a document's contribution to the graph.

Order of operations for a document:
  1. Remove its previous evidence (reprocessing replaces, never duplicates).
  2. Cluster its mentions and resolve them against the workspace's entities.
  3. Write evidence rows (PostgreSQL), then project the affected entities and
     relationships into Neo4j from the evidence that remains.

All of this runs under a per-workspace lock so two documents processed at the
same time can't both create "Vendor Alpha".
"""

import logging
import uuid
from collections import Counter, defaultdict
from contextlib import asynccontextmanager
from dataclasses import dataclass

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.redis import get_redis
from app.graph import store
from app.graph.extraction import ChunkGraph
from app.graph.resolution import (
    Mention,
    cluster_document_mentions,
    normalize_name,
    relationship_id,
    resolve_against_workspace,
)
from app.graph.schema import DOCUMENT_SCOPED_TYPES, EntityType, type_group
from app.models import Document, DocumentChunk, EntityMention, RelationshipEvidence

logger = logging.getLogger(__name__)

LOCK_TIMEOUT_SECONDS = 300


@asynccontextmanager
async def workspace_graph_lock(workspace_id: uuid.UUID):
    lock = get_redis().lock(
        f"atlas:graph-lock:{workspace_id}", timeout=LOCK_TIMEOUT_SECONDS, blocking_timeout=LOCK_TIMEOUT_SECONDS
    )
    acquired = await lock.acquire()
    if not acquired:
        raise RuntimeError("Timed out waiting for the workspace graph lock.")
    try:
        yield
    finally:
        try:
            await lock.release()
        except Exception:  # noqa: BLE001 - lock may have expired
            logger.warning("Graph lock for workspace %s expired before release", workspace_id)


RelMeta = tuple[uuid.UUID, uuid.UUID, uuid.UUID, str]  # (id, source, target, type)


async def _delete_document_evidence(db: AsyncSession, document_id: uuid.UUID) -> tuple[set[uuid.UUID], list[RelMeta]]:
    entity_ids = set(
        (await db.scalars(select(EntityMention.entity_id).where(EntityMention.document_id == document_id))).all()
    )
    rels = (
        await db.execute(
            select(
                RelationshipEvidence.relationship_id,
                RelationshipEvidence.source_entity_id,
                RelationshipEvidence.target_entity_id,
                RelationshipEvidence.relation_type,
            )
            .where(RelationshipEvidence.document_id == document_id)
            .distinct()
        )
    ).all()
    await db.execute(delete(EntityMention).where(EntityMention.document_id == document_id))
    await db.execute(delete(RelationshipEvidence).where(RelationshipEvidence.document_id == document_id))
    await db.flush()
    return entity_ids, [tuple(r) for r in rels]


async def sync_graph(
    db: AsyncSession,
    org_id: uuid.UUID,
    workspace_id: uuid.UUID,
    entity_ids: set[uuid.UUID],
    rels: list[RelMeta],
) -> None:
    """Project the current evidence for the given ids into Neo4j."""
    mention_rows = (
        await db.scalars(
            select(EntityMention).where(
                EntityMention.workspace_id == workspace_id, EntityMention.entity_id.in_(entity_ids)
            )
        )
    ).all() if entity_ids else []
    by_entity: dict[uuid.UUID, list[EntityMention]] = defaultdict(list)
    for row in mention_rows:
        by_entity[row.entity_id].append(row)

    entity_aggs = []
    for eid, rows in by_entity.items():
        etype = Counter(r.entity_type for r in rows).most_common(1)[0][0]
        names = sorted({r.surface_form for r in rows}, key=lambda n: (-len(n), n))
        aliases = sorted({a for r in rows for a in [r.surface_form, *(r.aliases or [])]})
        normalized = sorted({n for n in (normalize_name(a) for a in aliases) if n})
        best = max(rows, key=lambda r: (r.confidence, len(r.description or "")))
        props: dict = {}
        for r in sorted(rows, key=lambda r: r.confidence):
            props.update(r.properties or {})
        doc_ids = sorted({str(r.document_id) for r in rows})
        entity_aggs.append(
            store.EntityAggregate(
                id=eid,
                name=names[0],
                type=etype,
                type_group=type_group(etype),
                normalized_name=normalize_name(names[0]) or names[0].lower(),
                document_scope=doc_ids[0] if EntityType(etype) in DOCUMENT_SCOPED_TYPES else None,
                aliases=[a for a in aliases if normalize_name(a) != normalize_name(names[0])],
                names_normalized=normalized,
                document_ids=doc_ids,
                chunk_ids=sorted({str(r.chunk_id) for r in rows}),
                mention_count=len(rows),
                confidence=round(max(r.confidence for r in rows), 3),
                description=best.description,
                properties=props,
            )
        )
    removed_entities = [eid for eid in entity_ids if eid not in by_entity]

    rel_ids = {r[0] for r in rels}
    evidence_rows = (
        await db.scalars(
            select(RelationshipEvidence).where(
                RelationshipEvidence.workspace_id == workspace_id,
                RelationshipEvidence.relationship_id.in_(rel_ids),
            )
        )
    ).all() if rel_ids else []
    by_rel: dict[uuid.UUID, list[RelationshipEvidence]] = defaultdict(list)
    for row in evidence_rows:
        by_rel[row.relationship_id].append(row)
    rel_aggs = []
    for rid, rows in by_rel.items():
        best = max(rows, key=lambda r: r.confidence)
        rel_aggs.append(
            store.RelationshipAggregate(
                id=rid,
                source_id=best.source_entity_id,
                target_id=best.target_entity_id,
                type=best.relation_type,
                description=best.description,
                document_ids=sorted({str(r.document_id) for r in rows}),
                chunk_ids=sorted({str(r.chunk_id) for r in rows}),
                evidence_count=len(rows),
                confidence=round(max(r.confidence for r in rows), 3),
            )
        )
    removed_rels = [r for r in rels if r[0] not in by_rel]

    # Entities first (relationships need both endpoints), deletions last.
    await store.sync_entities(org_id, workspace_id, entity_aggs, [])
    await store.sync_relationships(org_id, workspace_id, rel_aggs, removed_rels)
    await store.sync_entities(org_id, workspace_id, [], removed_entities)


@dataclass
class GraphBuildResult:
    entities: int
    relationships: int
    new_entities: int
    merged_entities: int
    possible_duplicates: int


async def build_document_graph(
    db: AsyncSession, doc: Document, chunk_graphs: list[tuple[DocumentChunk, ChunkGraph]]
) -> GraphBuildResult:
    org_id, ws_id = doc.organization_id, doc.workspace_id
    async with workspace_graph_lock(ws_id):
        old_entities, old_rels = await _delete_document_evidence(db, doc.id)

        mentions: list[Mention] = []
        for chunk, graph in chunk_graphs:
            for g in graph.entities:
                e = g.entity
                mentions.append(
                    Mention(
                        chunk_id=chunk.id,
                        name=e.name,
                        type=e.type,
                        description=e.description,
                        aliases=e.aliases,
                        properties={p.key: p.value for p in e.properties},
                        evidence=e.evidence,
                        confidence=round(g.confidence, 3),
                    )
                )
        clusters = cluster_document_mentions(mentions)
        cluster_of: dict[tuple[uuid.UUID, str], int] = {}
        for i, cluster in enumerate(clusters):
            for m in cluster.mentions:
                cluster_of[(m.chunk_id, m.name)] = i

        # Neighbour names give resolution context ("connected to the same things").
        for chunk, graph in chunk_graphs:
            for g in graph.relationships:
                s = cluster_of.get((chunk.id, g.relationship.source))
                t = cluster_of.get((chunk.id, g.relationship.target))
                if s is not None and t is not None and s != t:
                    clusters[s].neighbor_names |= clusters[t].names
                    clusters[t].neighbor_names |= clusters[s].names

        existing = await store.load_candidates(ws_id, {c.group for c in clusters})
        duplicates = resolve_against_workspace(clusters, existing, doc.id)

        for cluster in clusters:
            for m in cluster.mentions:
                db.add(
                    EntityMention(
                        organization_id=org_id,
                        workspace_id=ws_id,
                        document_id=doc.id,
                        chunk_id=m.chunk_id,
                        entity_id=cluster.entity_id,
                        surface_form=m.name[:300],
                        entity_type=cluster.type.value,
                        description=m.description,
                        aliases=m.aliases,
                        properties=m.properties,
                        evidence=m.evidence,
                        confidence=m.confidence,
                    )
                )

        new_rels: list[RelMeta] = []
        for chunk, graph in chunk_graphs:
            for g in graph.relationships:
                rel = g.relationship
                s = cluster_of.get((chunk.id, rel.source))
                t = cluster_of.get((chunk.id, rel.target))
                if s is None or t is None:
                    continue
                source_id, target_id = clusters[s].entity_id, clusters[t].entity_id
                if source_id == target_id:
                    continue
                rid = relationship_id(ws_id, source_id, rel.type.value, target_id)
                new_rels.append((rid, source_id, target_id, rel.type.value))
                db.add(
                    RelationshipEvidence(
                        organization_id=org_id,
                        workspace_id=ws_id,
                        document_id=doc.id,
                        chunk_id=chunk.id,
                        relationship_id=rid,
                        source_entity_id=source_id,
                        target_entity_id=target_id,
                        relation_type=rel.type.value,
                        description=rel.description,
                        evidence=rel.evidence,
                        confidence=round(g.confidence, 3),
                    )
                )
        await db.flush()

        entity_ids = old_entities | {c.entity_id for c in clusters}
        rel_meta = list({r[0]: r for r in [*old_rels, *new_rels]}.values())
        await sync_graph(db, org_id, ws_id, entity_ids, rel_meta)
        await store.link_possible_duplicates(ws_id, duplicates)

        return GraphBuildResult(
            entities=len(clusters),
            relationships=len({r[0] for r in new_rels}),
            new_entities=sum(1 for c in clusters if c.is_new),
            merged_entities=sum(1 for c in clusters if not c.is_new),
            possible_duplicates=len(duplicates),
        )


async def remove_document_graph(db: AsyncSession, doc: Document) -> None:
    """Remove a document's evidence and everything that depended only on it."""
    async with workspace_graph_lock(doc.workspace_id):
        entity_ids, rels = await _delete_document_evidence(db, doc.id)
        await sync_graph(db, doc.organization_id, doc.workspace_id, entity_ids, rels)
