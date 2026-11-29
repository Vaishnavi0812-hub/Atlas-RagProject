"""Answering a question end to end, as a stream of server-sent events.

Events, in order:
    retrieval  {steps, sources, graph}     once retrieval finishes
    token      {text}                      for each streamed piece of the answer
    done       {message}                   the saved assistant message
    error      {message}                   if anything fails (message saved as error)
"""

import asyncio
import json
import logging
import time
import uuid
from collections.abc import AsyncIterator
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.embeddings import EmbeddingError
from app.ai.llm import LLMError, LLMUsage, estimate_cost_usd
from app.db.session import SessionLocal
from app.models import AIUsageEvent, Message
from app.rag.engine import Context, build_context, cited_indices, generate_answer, retrieve, suggest_follow_ups
from app.rag.types import RetrievalMode, RetrievalResult, RetrievalSettings

logger = logging.getLogger(__name__)


def sse(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"


def serialize_sources(context: Context, answer: str | None = None) -> list[dict]:
    cited = cited_indices(answer, len(context.sources)) if answer else set()
    return [
        {
            "index": i,
            "chunk_id": str(p.chunk_id),
            "document_id": str(p.document_id),
            "filename": p.filename,
            "page_number": p.page_number,
            "chunk_index": p.chunk_index,
            "excerpt": p.content[:900],
            "score": round(p.score, 4),
            "vector_score": round(p.vector_score, 4) if p.vector_score is not None else None,
            "graph_score": round(p.graph_score, 4) if p.graph_score is not None else None,
            "origins": sorted(p.origins),
            "cited": i in cited,
        }
        for i, p in enumerate(context.sources, start=1)
    ]


def serialize_graph(result: RetrievalResult, context: Context) -> dict:
    index = {p.chunk_id: i for i, p in enumerate(context.sources, start=1)}
    return {
        "entities": [
            {"id": e.id, "name": e.name, "type": e.type, "matched_from": e.matched_from} for e in result.entities[:30]
        ],
        "facts": [
            {
                "relationship_id": f.relationship_id,
                "source": {"id": f.source.id, "name": f.source.name, "type": f.source.type},
                "type": f.type,
                "target": {"id": f.target.id, "name": f.target.name, "type": f.target.type},
                "description": f.description,
                "evidence": f.evidence,
                "confidence": round(f.confidence, 3),
                "score": round(f.score, 4),
                "hop": f.hop,
                "source_index": index.get(f.evidence_chunk_id),
            }
            for f in context.facts
        ],
        "paths": result.paths,
    }


def serialize_steps(result: RetrievalResult) -> list[dict]:
    return [{"name": s.name, "label": s.label, "detail": s.detail, "ms": s.ms} for s in result.steps]


def message_out(m: Message) -> dict:
    return {
        "id": str(m.id),
        "conversation_id": str(m.conversation_id),
        "role": m.role,
        "content": m.content,
        "mode": m.mode,
        "status": m.status,
        "error": m.error,
        "question": m.question,
        "sources": m.sources or [],
        "graph": m.graph or {},
        "steps": m.steps or [],
        "followups": m.followups or [],
        "settings": m.settings or {},
        "metrics": m.metrics or {},
        "feedback": m.feedback,
        "created_at": m.created_at.isoformat() if m.created_at else None,
    }


def _usage_event(org_id, ws_id, operation: str, usage: LLMUsage, provider: str = "gemini", **details) -> AIUsageEvent:
    return AIUsageEvent(
        organization_id=org_id,
        workspace_id=ws_id,
        operation=operation,
        provider=provider,
        model=usage.model,
        request_count=1,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        latency_ms=usage.latency_ms,
        details=details,
    )


async def run_answer(
    *,
    org_id: uuid.UUID,
    ws_id: uuid.UUID,
    message_id: uuid.UUID,
    question: str,
    mode: RetrievalMode,
    config: RetrievalSettings,
    history: list[tuple[str, str]],
) -> AsyncIterator[str]:
    """Retrieve, stream the answer and persist it on `message_id`."""
    async with SessionLocal() as db:
        message = await db.get(Message, message_id)
        started = time.perf_counter()
        text = ""
        try:
            result = await retrieve(db, org_id, ws_id, question, mode, config, history)
            retrieval_ms = round((time.perf_counter() - started) * 1000)
            context = build_context(result, config)
            message.question = result.question
            message.steps = serialize_steps(result)
            message.graph = serialize_graph(result, context)
            message.sources = serialize_sources(context)
            yield sse("retrieval", {"steps": message.steps, "sources": message.sources, "graph": message.graph})

            gen_started = time.perf_counter()
            first_token_ms = None
            usage: LLMUsage | None = None
            async for chunk in generate_answer(result.question, context, history):
                if chunk.text:
                    if first_token_ms is None:
                        first_token_ms = round((time.perf_counter() - started) * 1000)
                    text += chunk.text
                    yield sse("token", {"text": chunk.text})
                if chunk.usage:
                    usage = chunk.usage
            generation_ms = round((time.perf_counter() - gen_started) * 1000)

            followups, follow_usage = await suggest_follow_ups(result.question, text) if context.sources else ([], None)

            helper_in = sum(u.input_tokens for u in result.usage) + (follow_usage.input_tokens if follow_usage else 0)
            helper_out = sum(u.output_tokens for u in result.usage) + (follow_usage.output_tokens if follow_usage else 0)
            message.content = text
            message.status = "complete"
            message.followups = followups
            message.sources = serialize_sources(context, text)
            message.metrics = {
                "latency_ms": round((time.perf_counter() - started) * 1000),
                "retrieval_ms": retrieval_ms,
                "generation_ms": generation_ms,
                "first_token_ms": first_token_ms,
                "answer_model": usage.model if usage else None,
                "input_tokens": (usage.input_tokens if usage else 0) + helper_in,
                "output_tokens": (usage.output_tokens if usage else 0) + helper_out,
                "answer_input_tokens": usage.input_tokens if usage else 0,
                "answer_output_tokens": usage.output_tokens if usage else 0,
                "cost_usd": estimate_cost_usd(usage) if usage and usage.model != "none" else None,
                "sources": len(context.sources),
                "facts": len(context.facts),
                "cited_sources": sum(1 for s in message.sources if s["cited"]),
            }
            if usage and usage.model != "none":
                db.add(_usage_event(org_id, ws_id, "answer", usage, mode=mode.value, message_id=str(message_id)))
            for u in result.usage:
                db.add(_usage_event(org_id, ws_id, "query_analysis", u, mode=mode.value))
            if follow_usage:
                db.add(_usage_event(org_id, ws_id, "follow_ups", follow_usage))
            await db.commit()
            yield sse("done", {"message": message_out(message)})
        except (LLMError, EmbeddingError) as exc:
            await _fail(db, message_id, str(exc), text)
            yield sse("error", {"message": str(exc)})
        except asyncio.CancelledError:
            # Client disconnected mid-answer: keep what was produced.
            await asyncio.shield(_fail(db, message_id, "The answer was interrupted.", text, status="interrupted"))
            raise
        except Exception:  # noqa: BLE001
            logger.exception("Answer generation failed for message %s", message_id)
            await _fail(db, message_id, "Something went wrong while answering. Please try again.", text)
            yield sse("error", {"message": "Something went wrong while answering. Please try again."})


async def _fail(db: AsyncSession, message_id: uuid.UUID, error: str, partial: str, status: str = "error") -> None:
    try:
        await db.rollback()
        message = await db.get(Message, message_id, populate_existing=True)
        if message:
            message.status = status
            message.error = error
            message.content = partial
            await db.commit()
    except Exception:  # noqa: BLE001
        logger.exception("Could not record failure for message %s", message_id)
