"""Data shared by the three retrieval pipelines and answer generation."""

import uuid
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field, model_validator

from app.core.config import settings


class RetrievalMode(StrEnum):
    STANDARD = "standard"  # vector search only (baseline)
    GRAPH = "graph"  # knowledge-graph traversal only
    HYBRID = "hybrid"  # both, fused


class RetrievalSettings(BaseModel):
    """Per-request retrieval knobs, bounded so no request can traverse or
    load unbounded amounts of data."""

    top_k: int = Field(default_factory=lambda: settings.rag_top_k, ge=1, le=30)
    score_threshold: float = Field(default_factory=lambda: settings.rag_score_threshold, ge=0, le=1)
    graph_depth: int = Field(default_factory=lambda: settings.rag_graph_depth, ge=1, le=5)
    max_facts: int = Field(default_factory=lambda: settings.rag_max_facts, ge=1, le=60)
    context_chunks: int = Field(default_factory=lambda: settings.rag_context_chunks, ge=1, le=30)
    context_token_limit: int = Field(default_factory=lambda: settings.rag_context_token_limit, ge=500, le=30000)
    rerank: bool = True
    vector_weight: float = Field(default_factory=lambda: settings.rag_vector_weight, ge=0, le=1)

    @model_validator(mode="after")
    def _context_holds_top_k(self) -> "RetrievalSettings":
        self.context_chunks = max(self.context_chunks, 1)
        return self


@dataclass
class Passage:
    """A document chunk retrieved as context."""

    chunk_id: uuid.UUID
    document_id: uuid.UUID
    filename: str
    page_number: int | None
    chunk_index: int
    content: str
    score: float
    origins: set[str] = field(default_factory=set)  # {"vector", "graph"}
    vector_score: float | None = None
    graph_score: float | None = None

    @property
    def tokens(self) -> int:
        return max(1, len(self.content) // 4)


@dataclass
class EntityHit:
    id: str
    name: str
    type: str
    matched_from: str | None = None  # the phrase in the question it was linked from


@dataclass
class Fact:
    """A relationship from the graph, with its best supporting passage."""

    relationship_id: str
    source: EntityHit
    type: str
    target: EntityHit
    description: str | None
    confidence: float
    score: float
    hop: int
    evidence: str | None = None
    evidence_chunk_id: uuid.UUID | None = None


@dataclass
class Step:
    name: str
    label: str
    detail: str
    ms: int


@dataclass
class RetrievalResult:
    mode: RetrievalMode
    question: str
    passages: list[Passage] = field(default_factory=list)
    facts: list[Fact] = field(default_factory=list)
    paths: list[list[dict[str, Any]]] = field(default_factory=list)  # reasoning chains for display
    entities: list[EntityHit] = field(default_factory=list)
    steps: list[Step] = field(default_factory=list)
    usage: list[Any] = field(default_factory=list)  # LLMUsage of helper calls
    embedding_tokens: int = 0
