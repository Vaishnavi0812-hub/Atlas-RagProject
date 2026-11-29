"""Comparison Lab: one question through several retrieval strategies.

All modes run concurrently on the same workspace, documents and settings, so
differences reflect the retrieval strategy alone. Results stream back as
each mode finishes:

    started {modes}  →  result {mode, ...} × n  →  done {id}
"""

import asyncio
import logging
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.embeddings import EmbeddingError
from app.ai.llm import LLMError, get_llm_provider
from app.api.deps import WorkspaceContext, get_ws_context, limit_ai
from app.db.session import SessionLocal, get_db
from app.evaluation.metrics import citation_coverage, judge_answer, retrieval_metrics
from app.models import AIUsageEvent, ComparisonRun
from app.rag.runner import answer_once
from app.rag.service import sse
from app.rag.types import RetrievalMode, RetrievalSettings

router = APIRouter(prefix="/organizations/{organization_id}/workspaces/{workspace_id}/lab", tags=["lab"])
logger = logging.getLogger(__name__)


class CompareRequest(BaseModel):
    question: str = Field(min_length=3, max_length=2000)
    modes: list[RetrievalMode] = Field(default_factory=lambda: list(RetrievalMode), min_length=1, max_length=3)
    settings: RetrievalSettings | None = None
    evaluate: bool = True
    expected_answer: str | None = Field(default=None, max_length=4000)
    expected_document_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)
    k: int = Field(default=3, ge=1, le=10)


async def _run_mode(org_id, ws_id, payload: CompareRequest, mode: RetrievalMode, config: RetrievalSettings) -> dict[str, Any]:
    """One mode, fully isolated: any failure becomes an error result for that
    mode instead of aborting the whole comparison."""
    try:
        return await _run_mode_inner(org_id, ws_id, payload, mode, config)
    except Exception:  # noqa: BLE001
        logger.exception("Comparison mode %s failed", mode.value)
        return {"mode": mode.value, "error": "This mode failed unexpectedly. Try again."}


async def _run_mode_inner(org_id, ws_id, payload: CompareRequest, mode: RetrievalMode, config: RetrievalSettings) -> dict[str, Any]:
    async with SessionLocal() as db:
        try:
            record = await answer_once(db, org_id, ws_id, payload.question, mode, config)
        except (LLMError, EmbeddingError) as exc:
            return {"mode": mode.value, "error": str(exc)}
        out = record.to_dict()
        scores: dict[str, Any] = {"citation_coverage": citation_coverage(record.answer) if record.context.sources else None}
        if payload.expected_document_ids:
            scores.update(
                retrieval_metrics(record.ranked_document_ids, {str(d) for d in payload.expected_document_ids}, payload.k)
            )
        usages = [u for u in [record.answer_usage, *record.helper_usage] if u]
        if payload.evaluate and record.context.sources:
            sources = [(i, p.filename, p.content) for i, p in enumerate(record.context.sources, start=1)]
            verdict, judge_usage = await judge_answer(
                get_llm_provider("answer"), record.question, record.answer, sources, payload.expected_answer
            )
            scores.update(verdict)
            if judge_usage:
                usages.append(judge_usage)
                out["metrics"]["judge_tokens"] = judge_usage.input_tokens + judge_usage.output_tokens
        for u in usages:
            db.add(
                AIUsageEvent(
                    organization_id=org_id,
                    workspace_id=ws_id,
                    operation="comparison",
                    provider="gemini",
                    model=u.model,
                    input_tokens=u.input_tokens,
                    output_tokens=u.output_tokens,
                    latency_ms=u.latency_ms,
                    details={"mode": mode.value},
                )
            )
        await db.commit()
        out["scores"] = scores
        return out


async def _compare(org_id, ws_id, user_id, payload: CompareRequest):
    config = payload.settings or RetrievalSettings()
    modes = list(dict.fromkeys(payload.modes))
    yield sse("started", {"modes": [m.value for m in modes]})
    results: dict[str, Any] = {}
    tasks = [asyncio.create_task(_run_mode(org_id, ws_id, payload, m, config)) for m in modes]
    try:
        for finished in asyncio.as_completed(tasks):
            result = await finished
            results[result["mode"]] = result
            yield sse("result", result)
    finally:
        for t in tasks:
            t.cancel()
    async with SessionLocal() as db:
        run = ComparisonRun(
            organization_id=org_id,
            workspace_id=ws_id,
            user_id=user_id,
            question=payload.question,
            settings={**config.model_dump(), "evaluate": payload.evaluate, "k": payload.k},
            expected_answer=payload.expected_answer,
            expected_document_ids=[str(d) for d in payload.expected_document_ids],
            results=results,
        )
        db.add(run)
        await db.commit()
        yield sse("done", {"id": str(run.id)})


@router.post("/compare", dependencies=[Depends(limit_ai)])
async def compare(payload: CompareRequest, ctx: WorkspaceContext = Depends(get_ws_context)) -> StreamingResponse:
    return StreamingResponse(
        _compare(ctx.workspace.organization_id, ctx.workspace.id, ctx.user.id, payload),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _summary(run: ComparisonRun) -> dict:
    return {
        "id": str(run.id),
        "question": run.question,
        "created_at": run.created_at.isoformat(),
        "modes": list(run.results.keys()),
        "scores": {m: r.get("scores", {}) for m, r in run.results.items()},
        "latency": {m: r.get("metrics", {}).get("latency_ms") for m, r in run.results.items()},
    }


@router.get("/comparisons")
async def list_comparisons(ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    rows = await db.scalars(
        select(ComparisonRun)
        .where(ComparisonRun.workspace_id == ctx.workspace.id, ComparisonRun.user_id == ctx.user.id)
        .order_by(ComparisonRun.created_at.desc())
        .limit(50)
    )
    return [_summary(r) for r in rows]


async def _own(db: AsyncSession, ctx: WorkspaceContext, run_id: uuid.UUID) -> ComparisonRun:
    run = await db.scalar(
        select(ComparisonRun).where(
            ComparisonRun.id == run_id,
            ComparisonRun.workspace_id == ctx.workspace.id,
            ComparisonRun.user_id == ctx.user.id,
        )
    )
    if run is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Comparison not found")
    return run


@router.get("/comparisons/{run_id}")
async def get_comparison(run_id: uuid.UUID, ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    run = await _own(db, ctx, run_id)
    return {**_summary(run), "settings": run.settings, "expected_answer": run.expected_answer,
            "expected_document_ids": run.expected_document_ids, "results": run.results}


@router.delete("/comparisons/{run_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_comparison(run_id: uuid.UUID, ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)) -> Response:
    await db.delete(await _own(db, ctx, run_id))
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
