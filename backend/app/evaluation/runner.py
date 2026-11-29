"""Executes an evaluation run (in the background worker).

Questions run sequentially, mode by mode, with the same pipeline as chat.
Each (question, mode) result is committed as it completes, so progress is
visible and a crash loses at most one item.
"""

import logging
import statistics
import uuid
from datetime import UTC, datetime

from sqlalchemy import select

from app.ai.embeddings import EmbeddingError
from app.ai.llm import LLMError, get_llm_provider
from app.db.session import SessionLocal
from app.evaluation.metrics import citation_coverage, judge_answer, retrieval_metrics
from app.models import AIUsageEvent, EvalQuestion, EvalResult, EvalRun
from app.rag.runner import answer_once
from app.rag.types import RetrievalMode, RetrievalSettings

logger = logging.getLogger(__name__)


def _usage_event(run: EvalRun, operation: str, usage, **details) -> AIUsageEvent:
    return AIUsageEvent(
        organization_id=run.organization_id,
        workspace_id=run.workspace_id,
        operation=operation,
        provider="gemini",
        model=usage.model,
        request_count=1,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        latency_ms=usage.latency_ms,
        details=details,
    )


async def evaluate_one(db, run: EvalRun, q: EvalQuestion, mode: RetrievalMode, config: RetrievalSettings) -> EvalResult:
    result = EvalResult(
        run_id=run.id,
        question_id=q.id,
        question=q.question,
        expected_answer=q.expected_answer,
        expected_document_ids=q.expected_document_ids or [],
        mode=mode.value,
    )
    try:
        record = await answer_once(db, run.organization_id, run.workspace_id, q.question, mode, config)
    except (LLMError, EmbeddingError) as exc:
        result.error = str(exc)
        return result

    relevant = set(q.expected_document_ids or [])
    metrics = retrieval_metrics(record.ranked_document_ids, relevant, run.k)
    metrics["citation_coverage"] = citation_coverage(record.answer) if record.context.sources else None
    metrics["sources"] = len(record.context.sources)
    metrics["facts"] = len(record.context.facts)
    metrics["answered"] = bool(record.context.sources)

    if record.answer_usage:
        db.add(_usage_event(run, "evaluation_answer", record.answer_usage, run_id=str(run.id), mode=mode.value))
    for u in record.helper_usage:
        db.add(_usage_event(run, "query_analysis", u, run_id=str(run.id), mode=mode.value))

    judge_tokens = (0, 0)
    if run.use_judge and record.context.sources:
        sources = [(i, p.filename, p.content) for i, p in enumerate(record.context.sources, start=1)]
        verdict, usage = await judge_answer(
            get_llm_provider("answer"), record.question, record.answer, sources, q.expected_answer
        )
        metrics.update(verdict)
        if usage:
            judge_tokens = (usage.input_tokens, usage.output_tokens)
            db.add(_usage_event(run, "evaluation_judge", usage, run_id=str(run.id), mode=mode.value))

    result.answer = record.answer
    result.retrieved_document_ids = record.ranked_document_ids
    result.sources = [
        {"index": i, "document_id": str(p.document_id), "filename": p.filename, "page_number": p.page_number, "origins": sorted(p.origins)}
        for i, p in enumerate(record.context.sources, start=1)
    ]
    result.metrics = {**metrics, "judge_input_tokens": judge_tokens[0], "judge_output_tokens": judge_tokens[1], "cost_usd": record.cost_usd}
    result.latency_ms = record.latency_ms
    result.input_tokens = record.input_tokens
    result.output_tokens = record.output_tokens
    return result


async def run_evaluation(run_id: uuid.UUID) -> str:
    async with SessionLocal() as db:
        run = await db.get(EvalRun, run_id)
        if run is None or run.status != "queued":
            return "skipped"
        questions = (
            await db.scalars(
                select(EvalQuestion).where(EvalQuestion.dataset_id == run.dataset_id).order_by(EvalQuestion.position, EvalQuestion.created_at)
            )
        ).all()
        modes = [RetrievalMode(m) for m in run.modes]
        run.status, run.started_at, run.total, run.progress = "running", datetime.now(UTC), len(questions) * len(modes), 0
        await db.commit()
        config = RetrievalSettings(**(run.settings or {}))
        try:
            for q in questions:
                for mode in modes:
                    if await db.get(EvalRun, run_id, populate_existing=True) is None:
                        return "cancelled"
                    db.add(await evaluate_one(db, run, q, mode, config))
                    run.progress += 1
                    await db.commit()
            run.status = "completed"
        except Exception as exc:  # noqa: BLE001
            logger.exception("Evaluation run %s failed", run_id)
            await db.rollback()
            run = await db.get(EvalRun, run_id, populate_existing=True)
            if run is None:
                return "cancelled"
            run.status, run.error = "failed", f"Unexpected error: {type(exc).__name__}"
        run.finished_at = datetime.now(UTC)
        await db.commit()
        return run.status


# ---------------------------------------------------------------- summary

METRICS = [
    "precision_at_k", "recall_at_k", "mrr", "faithfulness", "answer_relevance",
    "correctness", "context_relevance", "citation_coverage",
]


def _mean(values: list[float]) -> float | None:
    return round(statistics.fmean(values), 4) if values else None


def summarize(results: list[EvalResult]) -> dict[str, dict]:
    """Aggregate per mode. Averages skip metrics a result couldn't have (e.g.
    recall without labelled documents) rather than counting them as zero."""
    by_mode: dict[str, list[EvalResult]] = {}
    for r in results:
        by_mode.setdefault(r.mode, []).append(r)
    summary = {}
    for mode, rows in by_mode.items():
        ok = [r for r in rows if not r.error]
        out = {"questions": len(rows), "errors": len(rows) - len(ok)}
        for metric in METRICS:
            out[metric] = _mean([r.metrics[metric] for r in ok if r.metrics.get(metric) is not None])
        hits = [r.metrics["hit_at_k"] for r in ok if "hit_at_k" in r.metrics]
        out["retrieval_success"] = _mean([1.0 if h else 0.0 for h in hits])
        out["answered_rate"] = _mean([1.0 if r.metrics.get("answered") else 0.0 for r in ok])
        latencies = sorted(r.latency_ms for r in ok)
        out["latency_avg_ms"] = round(statistics.fmean(latencies)) if latencies else None
        out["latency_p50_ms"] = latencies[len(latencies) // 2] if latencies else None
        out["input_tokens"] = sum(r.input_tokens for r in ok)
        out["output_tokens"] = sum(r.output_tokens for r in ok)
        out["judge_tokens"] = sum(r.metrics.get("judge_input_tokens", 0) + r.metrics.get("judge_output_tokens", 0) for r in ok)
        costs = [r.metrics.get("cost_usd") for r in ok]
        out["cost_usd"] = round(sum(costs), 6) if costs and all(c is not None for c in costs) else None
        ratings = [r.human_rating for r in rows if r.human_rating]
        out["human_rating"] = _mean([float(x) for x in ratings])
        out["human_rated"] = len(ratings)
        summary[mode] = out
    return summary
