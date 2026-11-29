"""Evaluation metrics.

Retrieval metrics compare the *documents* the context drew on (in rank
order) with the documents a human marked as containing the answer. They are
computed exactly, with no model involved.

Answer-quality metrics need judgement, so an LLM judge assesses them in one
structured call; each score is derived from the judge's itemised verdicts
(e.g. faithfulness = supported claims / claims), not from a single opaque number.
"""

import re

from pydantic import BaseModel, Field

from app.ai.llm import LLMError, LLMProvider, LLMUsage

# ---------------------------------------------------------------- retrieval


def precision_at_k(ranked: list[str], relevant: set[str], k: int) -> float:
    if k <= 0:
        return 0.0
    return sum(1 for d in ranked[:k] if d in relevant) / k


def recall_at_k(ranked: list[str], relevant: set[str], k: int) -> float | None:
    if not relevant:
        return None
    return sum(1 for d in ranked[:k] if d in relevant) / len(relevant)


def reciprocal_rank(ranked: list[str], relevant: set[str]) -> float:
    for i, d in enumerate(ranked, start=1):
        if d in relevant:
            return 1.0 / i
    return 0.0


def hit_at_k(ranked: list[str], relevant: set[str], k: int) -> bool:
    return any(d in relevant for d in ranked[:k])


def retrieval_metrics(ranked: list[str], relevant: set[str], k: int) -> dict:
    if not relevant:
        return {}
    return {
        "precision_at_k": round(precision_at_k(ranked, relevant, k), 4),
        "recall_at_k": round(recall_at_k(ranked, relevant, k) or 0.0, 4),
        "mrr": round(reciprocal_rank(ranked, relevant), 4),
        "hit_at_k": hit_at_k(ranked, relevant, k),
        "k": k,
    }


# ---------------------------------------------------------------- citations

_SENTENCE = re.compile(r"(?<=[.!?])\s+|\n+")
_CITE = re.compile(r"\[\d{1,3}\]")


def citation_coverage(answer: str) -> float | None:
    """Share of substantive answer sentences that carry a citation."""
    sentences = [
        s.strip()
        for s in _SENTENCE.split(answer)
        if len(re.sub(r"[#*\-\s\d.:]", "", s)) > 25  # skip headings, bullets markers, fragments
    ]
    if not sentences:
        return None
    return round(sum(1 for s in sentences if _CITE.search(s)) / len(sentences), 4)


# ---------------------------------------------------------------- LLM judge


class ClaimCheck(BaseModel):
    claim: str = Field(description="One factual claim made in the answer.")
    supported: bool = Field(description="True only if the numbered sources state it.")


class JudgeVerdict(BaseModel):
    claims: list[ClaimCheck] = Field(default_factory=list)
    answer_relevance: float = Field(ge=0, le=1, description="How directly the answer addresses the question.")
    correctness: float | None = Field(
        default=None, ge=0, le=1, description="Agreement with the expected answer; null if none given."
    )
    relevant_sources: list[int] = Field(
        default_factory=list, description="Numbers of the sources that are relevant to the question."
    )
    rationale: str = Field(description="One or two sentences explaining the scores.")


JUDGE_SYSTEM = """You evaluate answers from a retrieval-augmented assistant. Be strict and literal.
1. List the factual claims in the ANSWER (skip statements that something is unknown or missing).
   For each, set supported=true only if the numbered SOURCES state it.
2. answer_relevance: 1 = fully answers the question; 0 = off-topic. Saying information is
   missing is relevant when it is genuinely missing.
3. correctness: compare with EXPECTED ANSWER if given (1 = same facts, 0 = contradicts or misses
   them); null if no expected answer.
4. relevant_sources: numbers of sources that contain information relevant to the question."""


def judge_prompt(question: str, answer: str, sources: list[tuple[int, str, str]], expected: str | None) -> str:
    lines = [f"QUESTION: {question}", ""]
    if expected:
        lines += [f"EXPECTED ANSWER: {expected}", ""]
    lines.append("SOURCES:")
    for n, filename, text in sources:
        lines.append(f"[{n}] ({filename}) {text[:800]}")
    lines += ["", f"ANSWER:\n{answer}"]
    return "\n".join(lines)


async def judge_answer(
    llm: LLMProvider, question: str, answer: str, sources: list[tuple[int, str, str]], expected: str | None
) -> tuple[dict, LLMUsage | None]:
    try:
        result = await llm.generate_structured(
            system=JUDGE_SYSTEM, prompt=judge_prompt(question, answer, sources, expected), schema=JudgeVerdict
        )
    except LLMError as exc:
        return {"judge_error": str(exc)}, None
    v = result.value
    claims = len(v.claims)
    relevant = {n for n in v.relevant_sources if 1 <= n <= len(sources)}
    return {
        "faithfulness": round(sum(c.supported for c in v.claims) / claims, 4) if claims else None,
        "answer_relevance": round(v.answer_relevance, 4),
        "correctness": round(v.correctness, 4) if v.correctness is not None and expected else None,
        "context_relevance": round(len(relevant) / len(sources), 4) if sources else None,
        "claims_total": claims,
        "claims_supported": sum(c.supported for c in v.claims),
        "unsupported_claims": [c.claim for c in v.claims if not c.supported][:5],
        "judge_rationale": v.rationale,
    }, result.usage
