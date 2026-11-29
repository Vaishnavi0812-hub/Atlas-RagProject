"""Application settings, loaded from environment variables.

All infrastructure endpoints and AI-provider choices are configurable so the
stack can run in Docker, locally, or against managed services without code
changes.
"""

from functools import lru_cache
from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

DEFAULT_JWT_SECRET = "change-me-to-a-long-random-string"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # --- Application ---
    app_name: str = "ATLAS"
    environment: Literal["development", "test", "production"] = "development"
    api_prefix: str = "/api/v1"
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:5180", "http://127.0.0.1:5180"]
    )

    # --- Security ---
    jwt_secret: str = DEFAULT_JWT_SECRET
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 60 * 12
    # "Keep me signed in": session length when the user opts in at login.
    remember_me_days: int = 30
    bcrypt_rounds: int = 12
    session_cookie_name: str = "atlas_session"
    invitation_expire_days: int = 7
    frontend_url: str = "http://localhost:5180"
    # Login throttling: attempts allowed per window, per email+IP.
    login_rate_limit: int = 10
    login_rate_window_seconds: int = 15 * 60
    # Per-user limits on operations that spend AI tokens or worker time.
    ai_requests_per_minute: int = 30
    evaluation_runs_per_hour: int = 20
    uploads_per_hour: int = 120

    # --- PostgreSQL ---
    database_url: str = "postgresql+asyncpg://atlas:atlas_dev_password@localhost:5442/atlas"

    # --- Neo4j ---
    neo4j_uri: str = "bolt://localhost:7688"
    neo4j_user: str = "neo4j"
    neo4j_password: str = "atlas_dev_password"

    # --- Qdrant ---
    qdrant_url: str = "http://localhost:6335"
    qdrant_collection: str = "atlas_chunks"

    # --- Redis ---
    redis_url: str = "redis://localhost:6380/0"

    # --- File storage ---
    storage_dir: str = "./storage"
    max_upload_mb: int = 50
    max_files_per_upload: int = 20

    # --- Ingestion ---
    default_chunk_size: int = 1200  # characters
    default_chunk_overlap: int = 200  # characters
    embedding_batch_size: int = 64
    ingestion_job_timeout_seconds: int = 30 * 60
    worker_max_jobs: int = 4

    # --- AI providers ---
    llm_provider: str = "gemini"
    gemini_api_key: str = ""
    # Answer generation (chat, comparison lab).
    llm_model: str = "gemini-3.5-flash"
    # Tried in order when a model is overloaded; the lite model last keeps
    # answers flowing (at some quality cost) when larger models are saturated.
    llm_fallback_models: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["gemini-3.8-flash", "gemini-3.5-flash-lite"]
    )
    # Gemini "thinking" depth for answers: "low" halves latency versus the
    # default while keeping multi-step reasoning. Empty = model default.
    llm_thinking_level: str = "low"
    # Bulk entity/relationship extraction: fast and inexpensive by default.
    extraction_model: str = "gemini-3.5-flash-lite"
    extraction_fallback_models: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["gemini-3.5-flash"]
    )
    # "gemini" in normal use; "hash" is an offline, deterministic provider used
    # by the test suite (no network, no API key).
    embedding_provider: str = "gemini"
    embedding_model: str = "gemini-embedding-001"
    embedding_dimensions: int = 768
    llm_timeout_seconds: float = 45.0
    llm_first_token_timeout_seconds: float = 20.0
    # Optional pricing (USD per 1M tokens) for cost estimates; unset = unknown.
    llm_input_usd_per_mtok: float | None = None
    llm_output_usd_per_mtok: float | None = None

    # --- Knowledge graph extraction ---
    extraction_enabled: bool = True
    extraction_concurrency: int = 3
    extraction_min_confidence: float = 0.5
    # Entity resolution: merge at or above this score; between the two
    # thresholds entities stay separate and are flagged as possible duplicates.
    entity_merge_threshold: float = 0.85
    entity_candidate_threshold: float = 0.72

    # --- Retrieval defaults (each request may override within limits) ---
    rag_top_k: int = 8
    rag_score_threshold: float = 0.35
    rag_graph_depth: int = 4
    rag_max_facts: int = 25
    rag_context_chunks: int = 10
    rag_context_token_limit: int = 6000
    rag_vector_weight: float = 0.5
    rag_history_turns: int = 3

    @field_validator("cors_origins", "llm_fallback_models", "extraction_fallback_models", mode="before")
    @classmethod
    def _split_csv(cls, value: object) -> object:
        if isinstance(value, str) and not value.startswith("["):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @model_validator(mode="after")
    def _production_safety(self) -> "Settings":
        # Fail fast rather than run production with development secrets.
        if self.environment == "production":
            problems = []
            if self.jwt_secret == DEFAULT_JWT_SECRET or len(self.jwt_secret) < 32:
                problems.append("JWT_SECRET must be a unique random value of at least 32 characters")
            if "atlas_dev_password" in self.database_url or self.neo4j_password == "atlas_dev_password":
                problems.append("database passwords must not use the development defaults")
            if any("localhost" in o or "127.0.0.1" in o for o in self.cors_origins):
                problems.append("CORS_ORIGINS must list the production frontend origin(s)")
            if problems:
                raise ValueError("Unsafe production configuration: " + "; ".join(problems))
        return self

    @property
    def is_production(self) -> bool:
        return self.environment == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
