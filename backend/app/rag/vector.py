"""Vector retrieval (the Standard RAG baseline) and the shared reranker."""

import re
import time
import uuid

from qdrant_client.http import models as qm
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.embeddings import get_embedding_provider
from app.core.config import settings
from app.db.qdrant import get_qdrant
from app.models import Document, DocumentChunk
from app.rag.types import Passage, Step

STOPWORDS = {
    "a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "is", "are", "was", "were", "be", "by",
    "with", "which", "what", "who", "whom", "how", "when", "where", "why", "do", "does", "did", "any", "if",
    "it", "its", "that", "this", "these", "those", "as", "at", "from", "could", "would", "should", "can",
    "will", "there", "their", "them", "they", "we", "our", "us", "you", "your", "i", "me", "my", "about",
    "into", "than", "then", "so", "not", "no", "yes", "have", "has", "had", "been", "being", "all", "some",
}


def keywords(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9][a-z0-9\-]+", text.lower()) if w not in STOPWORDS and len(w) > 2}


def rerank(passages: list[Passage], question: str) -> list[Passage]:
    """Lightweight lexical reranker: boosts passages that contain the question's
    distinctive terms (exact names, codes, numbers), which dense embeddings can
    under-weight. Scores stay comparable within one result list."""
    terms = keywords(question)
    if not terms:
        return passages
    for p in passages:
        found = keywords(p.content) & terms
        p.score = p.score * (1 + 0.5 * len(found) / len(terms))
    return sorted(passages, key=lambda p: p.score, reverse=True)


async def load_passages(db: AsyncSession, workspace_id: uuid.UUID, chunk_ids: list[uuid.UUID]) -> dict[uuid.UUID, Passage]:
    """Chunk rows for ids, restricted to completed documents in the workspace
    (a vector or graph reference can never surface a deleted document)."""
    if not chunk_ids:
        return {}
    rows = await db.execute(
        select(DocumentChunk, Document.filename)
        .join(Document, Document.id == DocumentChunk.document_id)
        .where(
            DocumentChunk.id.in_(chunk_ids),
            DocumentChunk.workspace_id == workspace_id,
            Document.status == "completed",
        )
    )
    return {
        c.id: Passage(
            chunk_id=c.id,
            document_id=c.document_id,
            filename=filename,
            page_number=c.page_number,
            chunk_index=c.chunk_index,
            content=c.content,
            score=0.0,
        )
        for c, filename in rows.all()
    }


async def vector_search(
    db: AsyncSession,
    org_id: uuid.UUID,
    workspace_id: uuid.UUID,
    question: str,
    top_k: int,
    score_threshold: float,
) -> tuple[list[Passage], list[Step], int]:
    steps: list[Step] = []
    started = time.perf_counter()
    provider = get_embedding_provider()
    query_vector = await provider.embed_query(question)
    steps.append(Step("embed", "Query embedding", f"{provider.model} · {len(query_vector)} dimensions", _ms(started)))

    started = time.perf_counter()
    response = await get_qdrant().query_points(
        collection_name=settings.qdrant_collection,
        query=query_vector,
        query_filter=qm.Filter(
            must=[
                qm.FieldCondition(key="organization_id", match=qm.MatchValue(value=str(org_id))),
                qm.FieldCondition(key="workspace_id", match=qm.MatchValue(value=str(workspace_id))),
            ]
        ),
        limit=top_k,
        score_threshold=score_threshold,
        with_payload=False,
    )
    hits = [(uuid.UUID(str(p.id)), float(p.score)) for p in response.points]
    found = await load_passages(db, workspace_id, [cid for cid, _ in hits])
    passages = []
    for chunk_id, score in hits:
        passage = found.get(chunk_id)
        if passage:
            passage.score = passage.vector_score = score
            passage.origins.add("vector")
            passages.append(passage)
    detail = f"{len(passages)} passages ≥ {score_threshold:.2f} similarity"
    if passages:
        detail += f" · best {passages[0].score:.2f}"
    steps.append(Step("vector_search", "Vector search (Qdrant)", detail, _ms(started)))
    return passages, steps, 0


def _ms(started: float) -> int:
    return round((time.perf_counter() - started) * 1000)
