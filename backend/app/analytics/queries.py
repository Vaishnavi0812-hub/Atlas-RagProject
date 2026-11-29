"""Workspace analytics computed from recorded events.

Every figure comes from rows the platform already writes (messages, documents,
AI usage events, extracted evidence). Nothing is sampled or estimated except
cost, which is only reported when pricing is configured.
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import Float, and_, cast, column, distinct, func, literal_column, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.chat import Conversation, Message
from app.models.document import Document
from app.models.graph import AIUsageEvent, EntityMention, RelationshipEvidence


def _metric(key: str):
    return cast(Message.metrics[key].astext, Float)


def _rate(part: int, whole: int) -> float | None:
    return round(part / whole, 4) if whole else None


def _ms(value) -> int | None:
    return round(value) if value is not None else None


def _day(column):
    # A literal (not a bound parameter) so SELECT and GROUP BY match exactly.
    return func.date_trunc(literal_column("'day'"), column)


async def workspace_analytics(db: AsyncSession, ws_id: uuid.UUID, days: int) -> dict[str, Any]:
    now = datetime.now(UTC)
    since = now - timedelta(days=days)
    answers = and_(Message.workspace_id == ws_id, Message.role == "assistant", Message.created_at >= since)
    complete = Message.status == "complete"

    # --- Questions & answer quality ---------------------------------------
    (total_q, ok_q, err_q, avg_lat, p95_lat, avg_ftt, up, down, src_total, cited_total) = (
        await db.execute(
            select(
                func.count(),
                func.count().filter(complete),
                func.count().filter(Message.status == "error"),
                func.avg(_metric("latency_ms")).filter(complete),
                func.percentile_cont(0.95).within_group(_metric("latency_ms")).filter(complete),
                func.avg(_metric("first_token_ms")).filter(complete),
                func.count().filter(Message.feedback == 1),
                func.count().filter(Message.feedback == -1),
                func.coalesce(func.sum(_metric("sources")).filter(complete), 0),
                func.coalesce(func.sum(_metric("cited_sources")).filter(complete), 0),
            ).where(answers)
        )
    ).one()

    active_users = await db.scalar(
        select(func.count(distinct(Conversation.user_id)))
        .join(Message, Message.conversation_id == Conversation.id)
        .where(answers)
    )

    mode_rows = (
        await db.execute(
            select(
                Message.mode,
                func.count(),
                func.avg(_metric("latency_ms")),
                func.percentile_cont(0.95).within_group(_metric("latency_ms")),
                func.avg(_metric("retrieval_ms")),
                func.avg(_metric("generation_ms")),
                func.avg(_metric("sources")),
                func.count().filter(Message.feedback == 1),
                func.count().filter(Message.feedback == -1),
            )
            .where(answers, complete, Message.mode.is_not(None))
            .group_by(Message.mode)
            .order_by(Message.mode)
        )
    ).all()
    modes = [
        {
            "mode": mode,
            "questions": n,
            "avg_latency_ms": _ms(lat),
            "p95_latency_ms": _ms(p95),
            "avg_retrieval_ms": _ms(ret),
            "avg_generation_ms": _ms(gen),
            "avg_sources": round(src, 2) if src is not None else None,
            "helpful_rate": _rate(fu, fu + fd),
        }
        for mode, n, lat, p95, ret, gen, src, fu, fd in mode_rows
    ]

    # --- Documents & ingestion --------------------------------------------
    processed = Document.status == "completed"
    doc_total, doc_ok, doc_failed, doc_pending, avg_proc, chunks = (
        await db.execute(
            select(
                func.count(),
                func.count().filter(processed),
                func.count().filter(Document.status == "failed"),
                func.count().filter(Document.status.in_(("queued", "processing"))),
                func.avg(Document.processing_ms).filter(processed),
                func.coalesce(func.sum(Document.chunk_count), 0),
            ).where(Document.workspace_id == ws_id)
        )
    ).one()

    by_type = [
        {"file_type": t, "documents": n, "processed": ok, "avg_processing_ms": _ms(ms)}
        for t, n, ok, ms in (
            await db.execute(
                select(
                    Document.file_type,
                    func.count(),
                    func.count().filter(processed),
                    func.avg(Document.processing_ms).filter(processed),
                )
                .where(Document.workspace_id == ws_id)
                .group_by(Document.file_type)
                .order_by(func.count().desc())
            )
        ).all()
    ]
    failures = [
        {"document_id": str(i), "filename": f, "stage": s, "error": e, "at": u.isoformat() if u else None}
        for i, f, s, e, u in (
            await db.execute(
                select(Document.id, Document.filename, Document.stage, Document.error, Document.updated_at)
                .where(Document.workspace_id == ws_id, Document.status == "failed")
                .order_by(Document.updated_at.desc())
                .limit(5)
            )
        ).all()
    ]

    entities = await db.scalar(
        select(func.count(distinct(EntityMention.entity_id))).where(EntityMention.workspace_id == ws_id)
    )
    relationships = await db.scalar(
        select(func.count(distinct(RelationshipEvidence.relationship_id))).where(
            RelationshipEvidence.workspace_id == ws_id
        )
    )

    # --- AI usage ------------------------------------------------------------
    usage_where = and_(AIUsageEvent.workspace_id == ws_id, AIUsageEvent.created_at >= since)
    total_tokens = func.sum(AIUsageEvent.input_tokens + AIUsageEvent.output_tokens)
    operations = [
        {
            "operation": op,
            "requests": int(req or 0),
            "input_tokens": int(i or 0),
            "output_tokens": int(o or 0),
            "avg_latency_ms": _ms(lat),
        }
        for op, req, i, o, lat in (
            await db.execute(
                select(
                    AIUsageEvent.operation,
                    func.sum(AIUsageEvent.request_count),
                    func.sum(AIUsageEvent.input_tokens),
                    func.sum(AIUsageEvent.output_tokens),
                    func.avg(AIUsageEvent.latency_ms),
                )
                .where(usage_where)
                .group_by(AIUsageEvent.operation)
                .order_by(total_tokens.desc())
            )
        ).all()
    ]
    models = [
        {"model": m, "requests": int(req or 0), "tokens": int(t or 0)}
        for m, req, t in (
            await db.execute(
                select(AIUsageEvent.model, func.sum(AIUsageEvent.request_count), total_tokens)
                .where(usage_where)
                .group_by(AIUsageEvent.model)
                .order_by(total_tokens.desc())
            )
        ).all()
    ]
    tokens_in = sum(o["input_tokens"] for o in operations)
    tokens_out = sum(o["output_tokens"] for o in operations)
    cost = None
    if settings.llm_input_usd_per_mtok is not None and settings.llm_output_usd_per_mtok is not None:
        cost = round(
            tokens_in / 1e6 * settings.llm_input_usd_per_mtok + tokens_out / 1e6 * settings.llm_output_usd_per_mtok, 4
        )

    # --- Daily series (every day in the window, zero-filled) ------------------
    q_daily = {
        d.date(): (n, err)
        for d, n, err in (
            await db.execute(
                select(_day(Message.created_at), func.count(), func.count().filter(Message.status == "error"))
                .where(answers)
                .group_by(_day(Message.created_at))
            )
        ).all()
    }
    d_daily = {
        d.date(): (ok, failed)
        for d, ok, failed in (
            await db.execute(
                select(
                    _day(Document.processing_completed_at),
                    func.count().filter(processed),
                    func.count().filter(Document.status == "failed"),
                )
                .where(Document.workspace_id == ws_id, Document.processing_completed_at >= since)
                .group_by(_day(Document.processing_completed_at))
            )
        ).all()
    }
    t_daily = {
        d.date(): int(t or 0)
        for d, t in (
            await db.execute(
                select(_day(AIUsageEvent.created_at), total_tokens)
                .where(usage_where)
                .group_by(_day(AIUsageEvent.created_at))
            )
        ).all()
    }
    start: date = since.date()
    daily = []
    for offset in range(days + 1):
        d = start + timedelta(days=offset)
        if d > now.date():
            break
        qn, qe = q_daily.get(d, (0, 0))
        dn, df = d_daily.get(d, (0, 0))
        daily.append(
            {
                "date": d.isoformat(),
                "questions": qn,
                "errors": qe,
                "documents": dn,
                "failed_documents": df,
                "tokens": t_daily.get(d, 0),
            }
        )

    # --- Most-relied-on documents ----------------------------------------------
    src = func.jsonb_array_elements(Message.sources).table_valued(column("value", JSONB)).render_derived("src")
    doc_id = src.c.value["document_id"].astext
    cited = func.count().filter(src.c.value["cited"].astext == "true")
    top_documents = [
        {"document_id": i, "filename": f, "citations": int(c), "retrievals": int(r)}
        for i, f, c, r in (
            await db.execute(
                select(doc_id, func.max(src.c.value["filename"].astext), cited, func.count())
                .select_from(Message)
                .join(src, src.c.value.is_not(None))
                .where(answers, complete)
                .group_by(doc_id)
                .order_by(cited.desc(), func.count().desc())
                .limit(8)
            )
        ).all()
    ]

    return {
        "window_days": days,
        "generated_at": now.isoformat(),
        "kpis": {
            "questions": total_q,
            "answered": ok_q,
            "answer_errors": err_q,
            "answer_success_rate": _rate(ok_q, total_q),
            "avg_latency_ms": _ms(avg_lat),
            "p95_latency_ms": _ms(p95_lat),
            "avg_first_token_ms": _ms(avg_ftt),
            "helpful": up,
            "not_helpful": down,
            "helpful_rate": _rate(up, up + down),
            "citation_rate": _rate(int(cited_total), int(src_total)),
            "active_users": active_users or 0,
            "documents": doc_total,
            "documents_processed": doc_ok,
            "documents_failed": doc_failed,
            "documents_pending": doc_pending,
            "ingestion_success_rate": _rate(doc_ok, doc_ok + doc_failed),
            "avg_processing_ms": _ms(avg_proc),
            "chunks": int(chunks),
            "entities": entities or 0,
            "relationships": relationships or 0,
            "input_tokens": tokens_in,
            "output_tokens": tokens_out,
            "ai_requests": sum(o["requests"] for o in operations),
            "cost_usd": cost,
        },
        "daily": daily,
        "modes": modes,
        "operations": operations,
        "models": models,
        "ingestion": {"by_type": by_type, "failures": failures},
        "top_documents": top_documents,
    }
