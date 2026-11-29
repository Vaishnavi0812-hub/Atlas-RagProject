"""Knowledge-graph API (workspace-scoped, viewer access).

Structure comes from Neo4j; supporting text, documents and pages come from
the PostgreSQL evidence tables, so every displayed node and edge can be traced
to the passages it was extracted from.
"""

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import WorkspaceContext, get_ws_context
from app.db.session import get_db
from app.graph import queries
from app.models import Document, DocumentChunk, EntityMention, RelationshipEvidence

router = APIRouter(
    prefix="/organizations/{organization_id}/workspaces/{workspace_id}/graph", tags=["graph"]
)


class GraphDataOut(BaseModel):
    nodes: list[dict[str, Any]]
    edges: list[dict[str, Any]]
    truncated: bool
    unconnected: int = 0


class EvidenceOut(BaseModel):
    id: uuid.UUID
    document_id: uuid.UUID
    filename: str
    chunk_id: uuid.UUID
    chunk_index: int
    page_number: int | None
    evidence: str
    confidence: float
    surface_form: str | None = None
    description: str | None = None


def _csv(value: str | None) -> list[str] | None:
    return [v.strip() for v in value.split(",") if v.strip()] if value else None


@router.get("/stats")
async def stats(ctx: WorkspaceContext = Depends(get_ws_context)) -> dict[str, Any]:
    return await queries.graph_stats(ctx.workspace.id)


@router.get("/overview", response_model=GraphDataOut)
async def overview(
    ctx: WorkspaceContext = Depends(get_ws_context),
    limit: int = Query(default=80, ge=1, le=300),
    types: str | None = Query(default=None, description="Comma-separated entity types"),
    relation_types: str | None = Query(default=None),
    min_confidence: float = Query(default=0.0, ge=0, le=1),
) -> GraphDataOut:
    data = await queries.overview(ctx.workspace.id, limit, _csv(types), _csv(relation_types), min_confidence)
    return GraphDataOut(**data.__dict__)


@router.get("/search")
async def search(
    ctx: WorkspaceContext = Depends(get_ws_context),
    q: str = Query(min_length=1, max_length=200),
    types: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=50),
) -> list[dict[str, Any]]:
    return await queries.search_entities(ctx.workspace.id, q, _csv(types), limit)


@router.get("/entities/{entity_id}")
async def entity_detail(
    entity_id: uuid.UUID,
    ctx: WorkspaceContext = Depends(get_ws_context),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    entity = await queries.get_entity(ctx.workspace.id, entity_id)
    if entity is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Entity not found")
    rows = await db.execute(
        select(EntityMention, Document.filename, DocumentChunk.chunk_index, DocumentChunk.page_number)
        .join(Document, Document.id == EntityMention.document_id)
        .join(DocumentChunk, DocumentChunk.id == EntityMention.chunk_id)
        .where(EntityMention.workspace_id == ctx.workspace.id, EntityMention.entity_id == entity_id)
        .order_by(EntityMention.confidence.desc())
        .limit(50)
    )
    mentions = [
        EvidenceOut(
            id=m.id,
            document_id=m.document_id,
            filename=filename,
            chunk_id=m.chunk_id,
            chunk_index=chunk_index,
            page_number=page,
            evidence=m.evidence,
            confidence=m.confidence,
            surface_form=m.surface_form,
            description=m.description,
        )
        for m, filename, chunk_index, page in rows.all()
    ]
    docs = await db.execute(
        select(Document.id, Document.filename, func.count(EntityMention.id))
        .join(EntityMention, EntityMention.document_id == Document.id)
        .where(EntityMention.workspace_id == ctx.workspace.id, EntityMention.entity_id == entity_id)
        .group_by(Document.id, Document.filename)
        .order_by(func.count(EntityMention.id).desc())
    )
    entity["mentions"] = [m.model_dump(mode="json") for m in mentions]
    entity["documents"] = [{"id": str(i), "filename": f, "mention_count": n} for i, f, n in docs.all()]
    return entity


@router.get("/entities/{entity_id}/neighborhood", response_model=GraphDataOut)
async def entity_neighborhood(
    entity_id: uuid.UUID,
    ctx: WorkspaceContext = Depends(get_ws_context),
    depth: int = Query(default=1, ge=1, le=3),
    limit: int = Query(default=40, ge=1, le=150),
    relation_types: str | None = Query(default=None),
) -> GraphDataOut:
    data = await queries.neighborhood(ctx.workspace.id, entity_id, depth, limit, _csv(relation_types))
    if not data.nodes:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Entity not found")
    return GraphDataOut(**data.__dict__)


@router.get("/paths")
async def paths(
    ctx: WorkspaceContext = Depends(get_ws_context),
    source: uuid.UUID = Query(),
    target: uuid.UUID = Query(),
    max_depth: int = Query(default=4, ge=1, le=6),
    limit: int = Query(default=5, ge=1, le=20),
) -> dict[str, Any]:
    if source == target:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Choose two different entities.")
    found = await queries.find_paths(ctx.workspace.id, source, target, max_depth, limit)
    return {"paths": found}


@router.get("/relationships/{relationship_id}")
async def relationship_evidence(
    relationship_id: uuid.UUID,
    ctx: WorkspaceContext = Depends(get_ws_context),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    rel = await queries.get_relationship(ctx.workspace.id, relationship_id)
    if rel is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Relationship not found")
    rows = await db.execute(
        select(RelationshipEvidence, Document.filename, DocumentChunk.chunk_index, DocumentChunk.page_number)
        .join(Document, Document.id == RelationshipEvidence.document_id)
        .join(DocumentChunk, DocumentChunk.id == RelationshipEvidence.chunk_id)
        .where(
            RelationshipEvidence.workspace_id == ctx.workspace.id,
            RelationshipEvidence.relationship_id == relationship_id,
        )
        .order_by(RelationshipEvidence.confidence.desc())
    )
    rel["evidence"] = [
        EvidenceOut(
            id=e.id,
            document_id=e.document_id,
            filename=filename,
            chunk_id=e.chunk_id,
            chunk_index=chunk_index,
            page_number=page,
            evidence=e.evidence,
            confidence=e.confidence,
            description=e.description,
        ).model_dump(mode="json")
        for e, filename, chunk_index, page in rows.all()
    ]
    return rel
