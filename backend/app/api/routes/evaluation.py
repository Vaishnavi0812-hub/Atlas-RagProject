"""Evaluation datasets, runs and results (workspace-scoped).

Viewers can read datasets and results; editors create datasets, start runs
and add human ratings.
"""

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import WorkspaceContext, get_ws_context, limit_eval_runs, require_ws_role
from app.core.permissions import Role
from app.db.session import get_db
from app.evaluation.runner import summarize
from app.ingestion.queue import JobQueue, get_job_queue
from app.models import Document, EvalDataset, EvalQuestion, EvalResult, EvalRun
from app.rag.types import RetrievalMode, RetrievalSettings

router = APIRouter(prefix="/organizations/{organization_id}/workspaces/{workspace_id}/evaluation", tags=["evaluation"])


class DatasetIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    description: str | None = Field(default=None, max_length=2000)


class QuestionIn(BaseModel):
    question: str = Field(min_length=3, max_length=2000)
    expected_answer: str | None = Field(default=None, max_length=4000)
    expected_document_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)
    tags: list[str] = Field(default_factory=list, max_length=10)


class RunIn(BaseModel):
    dataset_id: uuid.UUID
    name: str | None = Field(default=None, max_length=160)
    modes: list[RetrievalMode] = Field(default_factory=lambda: list(RetrievalMode), min_length=1, max_length=3)
    settings: RetrievalSettings | None = None
    k: int = Field(default=3, ge=1, le=10)
    use_judge: bool = True


class RatingIn(BaseModel):
    rating: int | None = Field(default=None, ge=1, le=5)
    note: str | None = Field(default=None, max_length=2000)


def _question_out(q: EvalQuestion) -> dict:
    return {
        "id": str(q.id),
        "question": q.question,
        "expected_answer": q.expected_answer,
        "expected_document_ids": q.expected_document_ids or [],
        "tags": q.tags or [],
    }


def _run_out(run: EvalRun, summary: dict | None = None) -> dict:
    return {
        "id": str(run.id),
        "dataset_id": str(run.dataset_id),
        "name": run.name,
        "modes": run.modes,
        "settings": run.settings,
        "k": run.k,
        "use_judge": run.use_judge,
        "status": run.status,
        "progress": run.progress,
        "total": run.total,
        "error": run.error,
        "created_at": run.created_at.isoformat(),
        "started_at": run.started_at.isoformat() if run.started_at else None,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
        "summary": summary or {},
    }


async def _dataset(db: AsyncSession, ctx: WorkspaceContext, dataset_id: uuid.UUID) -> EvalDataset:
    ds = await db.scalar(select(EvalDataset).where(EvalDataset.id == dataset_id, EvalDataset.workspace_id == ctx.workspace.id))
    if ds is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Dataset not found")
    return ds


async def _valid_doc_ids(db: AsyncSession, ctx: WorkspaceContext, ids: list[uuid.UUID]) -> list[str]:
    if not ids:
        return []
    found = set(await db.scalars(select(Document.id).where(Document.id.in_(ids), Document.workspace_id == ctx.workspace.id)))
    missing = [i for i in ids if i not in found]
    if missing:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Expected documents must belong to this workspace.")
    return [str(i) for i in ids]


# ---------------------------------------------------------------- datasets


@router.get("/datasets")
async def list_datasets(ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    counts = dict(
        (await db.execute(
            select(EvalQuestion.dataset_id, func.count()).join(EvalDataset).where(EvalDataset.workspace_id == ctx.workspace.id).group_by(EvalQuestion.dataset_id)
        )).all()
    )
    rows = await db.scalars(select(EvalDataset).where(EvalDataset.workspace_id == ctx.workspace.id).order_by(EvalDataset.created_at.desc()))
    return [
        {"id": str(d.id), "name": d.name, "description": d.description, "questions": counts.get(d.id, 0), "created_at": d.created_at.isoformat()}
        for d in rows
    ]


@router.post("/datasets", status_code=status.HTTP_201_CREATED)
async def create_dataset(payload: DatasetIn, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)):
    ds = EvalDataset(organization_id=ctx.workspace.organization_id, workspace_id=ctx.workspace.id, created_by_id=ctx.user.id, name=payload.name.strip(), description=payload.description)
    db.add(ds)
    await db.commit()
    return {"id": str(ds.id), "name": ds.name, "description": ds.description, "questions": 0, "created_at": ds.created_at.isoformat()}


SAMPLE_QUESTIONS = [
    ("Which component does Vendor Alpha supply, and which product uses it?",
     "Vendor Alpha Components Ltd. is the sole supplier of the HX-200 hydraulic actuator, which is used in Product X.",
     ["vendor-alpha-supply-agreement.md", "product-x-technical-specification.txt"], ["single-hop"]),
    ("When does Contract 123 expire, and how must renewal be requested?",
     "Contract 123 expires on 31 December 2026. It renews for two years only if written notice is given at least 90 days before expiry (by 2 October 2026).",
     ["contract-123-summary.pdf"], ["contract"]),
    ("Which projects could be affected if Vendor Alpha fails to deliver, and do any have contracts expiring soon?",
     "Project Delta and Project Orion use Product X, which depends on Vendor Alpha's HX-200 actuator. Project Delta is governed by Contract 123, which expires on 31 December 2026.",
     ["vendor-alpha-supply-agreement.md", "product-x-technical-specification.txt", "project-delta-charter.docx", "contract-123-summary.pdf"], ["multi-hop"]),
    ("How many recent HX-200 deliveries from Vendor Alpha were late, and what would one more late delivery mean?",
     "Two of the last three deliveries were late (April by 12 business days, July by 15). One more late delivery within twelve months would be a material performance failure under agreement MSA-2024-017.",
     ["q3-2026-procurement-report.md", "vendor-alpha-supply-agreement.md"], ["multi-hop", "vendor"]),
    ("What safety stock does policy require for single-source components, and what is the plan for the HX-200?",
     "The Supplier Risk Policy requires at least eight weeks of safety stock for single-source components; Procurement plans to raise HX-200 safety stock from six to ten weeks by 31 October 2026.",
     ["supplier-risk-policy.md", "q3-2026-procurement-report.md"], ["compliance"]),
    ("What liquidated damages apply if Milestone M3 of Contract 123 is delivered late?",
     "EUR 25,000 per week of delay, capped at 10% of the contract value.",
     ["contract-123-summary.pdf"], ["contract", "financial"]),
]


@router.post("/datasets/sample", status_code=status.HTTP_201_CREATED)
async def create_sample_dataset(ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)):
    """Questions for the bundled Northwind sample documents, with ground truth
    linked to those documents in this workspace."""
    docs = dict((await db.execute(select(Document.filename, Document.id).where(Document.workspace_id == ctx.workspace.id))).all())
    needed = {f for _, _, files, _ in SAMPLE_QUESTIONS for f in files}
    if not needed & set(docs):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Upload the sample documents from sample_data/ to use the sample dataset.")
    ds = EvalDataset(organization_id=ctx.workspace.organization_id, workspace_id=ctx.workspace.id, created_by_id=ctx.user.id,
                     name="Northwind sample questions", description="Single- and multi-hop questions over the bundled Northwind sample documents.")
    db.add(ds)
    await db.flush()
    for i, (q, a, files, tags) in enumerate(SAMPLE_QUESTIONS):
        db.add(EvalQuestion(dataset_id=ds.id, question=q, expected_answer=a, expected_document_ids=[str(docs[f]) for f in files if f in docs], tags=tags, position=i))
    await db.commit()
    return {"id": str(ds.id), "name": ds.name, "description": ds.description, "questions": len(SAMPLE_QUESTIONS), "created_at": ds.created_at.isoformat()}


@router.get("/datasets/{dataset_id}")
async def get_dataset(dataset_id: uuid.UUID, ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    ds = await _dataset(db, ctx, dataset_id)
    questions = await db.scalars(select(EvalQuestion).where(EvalQuestion.dataset_id == ds.id).order_by(EvalQuestion.position, EvalQuestion.created_at))
    return {"id": str(ds.id), "name": ds.name, "description": ds.description, "created_at": ds.created_at.isoformat(),
            "questions": [_question_out(q) for q in questions]}


@router.patch("/datasets/{dataset_id}")
async def update_dataset(dataset_id: uuid.UUID, payload: DatasetIn, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)):
    ds = await _dataset(db, ctx, dataset_id)
    ds.name, ds.description = payload.name.strip(), payload.description
    await db.commit()
    return {"id": str(ds.id), "name": ds.name, "description": ds.description}


@router.delete("/datasets/{dataset_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_dataset(dataset_id: uuid.UUID, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)) -> Response:
    await db.delete(await _dataset(db, ctx, dataset_id))
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/datasets/{dataset_id}/questions", status_code=status.HTTP_201_CREATED)
async def add_question(dataset_id: uuid.UUID, payload: QuestionIn, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)):
    ds = await _dataset(db, ctx, dataset_id)
    position = (await db.scalar(select(func.max(EvalQuestion.position)).where(EvalQuestion.dataset_id == ds.id))) or 0
    q = EvalQuestion(dataset_id=ds.id, question=payload.question.strip(), expected_answer=payload.expected_answer,
                     expected_document_ids=await _valid_doc_ids(db, ctx, payload.expected_document_ids), tags=payload.tags, position=position + 1)
    db.add(q)
    await db.commit()
    return _question_out(q)


async def _question(db: AsyncSession, ctx: WorkspaceContext, dataset_id: uuid.UUID, question_id: uuid.UUID) -> EvalQuestion:
    await _dataset(db, ctx, dataset_id)
    q = await db.scalar(select(EvalQuestion).where(EvalQuestion.id == question_id, EvalQuestion.dataset_id == dataset_id))
    if q is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Question not found")
    return q


@router.put("/datasets/{dataset_id}/questions/{question_id}")
async def update_question(dataset_id: uuid.UUID, question_id: uuid.UUID, payload: QuestionIn, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)):
    q = await _question(db, ctx, dataset_id, question_id)
    q.question, q.expected_answer, q.tags = payload.question.strip(), payload.expected_answer, payload.tags
    q.expected_document_ids = await _valid_doc_ids(db, ctx, payload.expected_document_ids)
    await db.commit()
    return _question_out(q)


@router.delete("/datasets/{dataset_id}/questions/{question_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_question(dataset_id: uuid.UUID, question_id: uuid.UUID, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)) -> Response:
    await db.delete(await _question(db, ctx, dataset_id, question_id))
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- runs


@router.post("/runs", status_code=status.HTTP_201_CREATED, dependencies=[Depends(limit_eval_runs)])
async def start_run(payload: RunIn, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db), queue: JobQueue = Depends(get_job_queue)):
    ds = await _dataset(db, ctx, payload.dataset_id)
    count = await db.scalar(select(func.count()).where(EvalQuestion.dataset_id == ds.id))
    if not count:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Add questions to the dataset first.")
    modes = list(dict.fromkeys(m.value for m in payload.modes))
    run = EvalRun(organization_id=ctx.workspace.organization_id, workspace_id=ctx.workspace.id, dataset_id=ds.id, created_by_id=ctx.user.id,
                  name=payload.name or f"{ds.name} · {', '.join(modes)}", modes=modes, settings=(payload.settings or RetrievalSettings()).model_dump(),
                  k=payload.k, use_judge=payload.use_judge, status="queued", total=count * len(modes))
    db.add(run)
    await db.commit()
    try:
        await queue.enqueue_evaluation(run.id)
    except Exception as exc:  # noqa: BLE001
        run.status, run.error = "failed", "The processing queue is unavailable."
        await db.commit()
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, run.error) from exc
    return _run_out(run)


async def _results(db: AsyncSession, run_id: uuid.UUID) -> list[EvalResult]:
    return list((await db.scalars(select(EvalResult).where(EvalResult.run_id == run_id).order_by(EvalResult.created_at))).all())


@router.get("/runs")
async def list_runs(ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db), dataset_id: uuid.UUID | None = None):
    query = select(EvalRun).where(EvalRun.workspace_id == ctx.workspace.id)
    if dataset_id:
        query = query.where(EvalRun.dataset_id == dataset_id)
    runs = (await db.scalars(query.order_by(EvalRun.created_at.desc()).limit(50))).all()
    return [_run_out(r, summarize(await _results(db, r.id))) for r in runs]


async def _run(db: AsyncSession, ctx: WorkspaceContext, run_id: uuid.UUID) -> EvalRun:
    run = await db.scalar(select(EvalRun).where(EvalRun.id == run_id, EvalRun.workspace_id == ctx.workspace.id))
    if run is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Run not found")
    return run


def _result_out(r: EvalResult) -> dict[str, Any]:
    return {
        "id": str(r.id), "question_id": str(r.question_id) if r.question_id else None, "question": r.question,
        "expected_answer": r.expected_answer, "expected_document_ids": r.expected_document_ids, "mode": r.mode,
        "answer": r.answer, "retrieved_document_ids": r.retrieved_document_ids, "sources": r.sources, "metrics": r.metrics,
        "latency_ms": r.latency_ms, "input_tokens": r.input_tokens, "output_tokens": r.output_tokens, "error": r.error,
        "human_rating": r.human_rating, "human_note": r.human_note,
    }


@router.get("/runs/{run_id}")
async def get_run(run_id: uuid.UUID, ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    run = await _run(db, ctx, run_id)
    results = await _results(db, run.id)
    return {**_run_out(run, summarize(results)), "results": [_result_out(r) for r in results]}


@router.delete("/runs/{run_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_run(run_id: uuid.UUID, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)) -> Response:
    await db.delete(await _run(db, ctx, run_id))
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/results/{result_id}")
async def rate_result(result_id: uuid.UUID, payload: RatingIn, ctx: WorkspaceContext = Depends(require_ws_role(Role.EDITOR)), db: AsyncSession = Depends(get_db)):
    """Human evaluation: a 1–5 rating and note alongside the automatic metrics."""
    row = (await db.execute(select(EvalResult, EvalRun).join(EvalRun, EvalRun.id == EvalResult.run_id)
                            .where(EvalResult.id == result_id, EvalRun.workspace_id == ctx.workspace.id))).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Result not found")
    result = row[0]
    result.human_rating, result.human_note = payload.rating, payload.note
    await db.commit()
    return _result_out(result)
