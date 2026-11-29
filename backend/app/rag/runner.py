"""Non-streaming question answering, shared by the Comparison Lab and the
evaluation runner. Uses exactly the same retrieval and generation code as
chat, so what is measured is what users get."""

import time
import uuid
from dataclasses import dataclass, field

from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.llm import LLMUsage, estimate_cost_usd
from app.rag.engine import Context, build_context, generate_answer, retrieve
from app.rag.service import serialize_graph, serialize_sources, serialize_steps
from app.rag.types import RetrievalMode, RetrievalResult, RetrievalSettings


@dataclass
class AnswerRecord:
    mode: RetrievalMode
    question: str
    answer: str
    result: RetrievalResult
    context: Context
    retrieval_ms: int
    generation_ms: int
    answer_usage: LLMUsage | None
    helper_usage: list[LLMUsage] = field(default_factory=list)

    @property
    def latency_ms(self) -> int:
        return self.retrieval_ms + self.generation_ms

    @property
    def input_tokens(self) -> int:
        return (self.answer_usage.input_tokens if self.answer_usage else 0) + sum(u.input_tokens for u in self.helper_usage)

    @property
    def output_tokens(self) -> int:
        return (self.answer_usage.output_tokens if self.answer_usage else 0) + sum(u.output_tokens for u in self.helper_usage)

    @property
    def cost_usd(self) -> float | None:
        usages = [u for u in [self.answer_usage, *self.helper_usage] if u and u.model != "none"]
        costs = [estimate_cost_usd(u) for u in usages]
        return round(sum(costs), 6) if costs and all(c is not None for c in costs) else None

    @property
    def ranked_document_ids(self) -> list[str]:
        """Distinct documents in the order the context ranked them."""
        seen: list[str] = []
        for p in self.context.sources:
            doc = str(p.document_id)
            if doc not in seen:
                seen.append(doc)
        return seen

    def to_dict(self) -> dict:
        return {
            "mode": self.mode.value,
            "question": self.question,
            "answer": self.answer,
            "sources": serialize_sources(self.context, self.answer),
            "graph": serialize_graph(self.result, self.context),
            "steps": serialize_steps(self.result),
            "metrics": {
                "latency_ms": self.latency_ms,
                "retrieval_ms": self.retrieval_ms,
                "generation_ms": self.generation_ms,
                "input_tokens": self.input_tokens,
                "output_tokens": self.output_tokens,
                "cost_usd": self.cost_usd,
                "answer_model": self.answer_usage.model if self.answer_usage else None,
                "sources": len(self.context.sources),
                "facts": len(self.context.facts),
                "documents": len(self.ranked_document_ids),
            },
        }


async def answer_once(
    db: AsyncSession,
    org_id: uuid.UUID,
    ws_id: uuid.UUID,
    question: str,
    mode: RetrievalMode,
    config: RetrievalSettings,
) -> AnswerRecord:
    started = time.perf_counter()
    result = await retrieve(db, org_id, ws_id, question, mode, config)
    context = build_context(result, config)
    retrieval_ms = round((time.perf_counter() - started) * 1000)

    started = time.perf_counter()
    text, usage = "", None
    async for chunk in generate_answer(result.question, context, []):
        text += chunk.text
        if chunk.usage:
            usage = chunk.usage
    generation_ms = round((time.perf_counter() - started) * 1000)
    return AnswerRecord(
        mode=mode,
        question=result.question,
        answer=text,
        result=result,
        context=context,
        retrieval_ms=retrieval_ms,
        generation_ms=generation_ms,
        answer_usage=usage if usage and usage.model != "none" else None,
        helper_usage=list(result.usage),
    )
