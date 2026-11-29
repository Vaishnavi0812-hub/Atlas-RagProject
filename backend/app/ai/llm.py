"""LLM providers.

Callers depend on `LLMProvider`, never on a vendor SDK, so models can be
swapped through configuration. Every call returns token usage so the
application can record consumption and estimated cost.
"""

import asyncio
import json
import logging
import time
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from functools import lru_cache
from typing import TypeVar

from pydantic import BaseModel, ValidationError

from app.core.config import settings

logger = logging.getLogger(__name__)

T = TypeVar("T", bound=BaseModel)


class LLMError(RuntimeError):
    """User-presentable LLM failure."""


@dataclass
class LLMUsage:
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    latency_ms: int = 0

    def __add__(self, other: "LLMUsage") -> "LLMUsage":
        return LLMUsage(
            model=self.model,
            input_tokens=self.input_tokens + other.input_tokens,
            output_tokens=self.output_tokens + other.output_tokens,
            latency_ms=self.latency_ms + other.latency_ms,
        )


@dataclass
class StructuredResult[M: BaseModel]:
    value: M
    usage: LLMUsage


@dataclass
class StreamChunk:
    """One streamed delta; the final chunk carries `usage` and empty text."""

    text: str = ""
    usage: LLMUsage | None = None


class LLMProvider(ABC):
    name: str
    model: str

    @abstractmethod
    async def generate_structured(
        self, *, system: str, prompt: str, schema: type[T], temperature: float = 0.0
    ) -> StructuredResult[T]:
        """Return output validated against `schema` (a Pydantic model)."""

    @abstractmethod
    def stream_text(self, *, system: str, prompt: str, temperature: float = 0.2) -> AsyncIterator[StreamChunk]:
        """Stream a free-text answer; the last chunk reports token usage."""


class _Overloaded(Exception):
    """A model stayed unavailable through its retries; try the next one."""


_TRANSIENT_NAMES = ("Timeout", "ConnectError", "NetworkError", "RemoteProtocolError", "ReadError", "WriteError")


def _is_transient_network_error(exc: BaseException) -> bool:
    # asyncio.TimeoutError is TimeoutError since Python 3.11.
    if isinstance(exc, TimeoutError | ConnectionError):
        return True
    return any(name in type(exc).__name__ for name in _TRANSIENT_NAMES)


class GeminiLLMProvider(LLMProvider):
    """Gemini with retries and model fallback.

    Each model gets a few attempts with exponential backoff on rate-limit and
    server errors. If it stays unavailable (e.g. "high demand"), the request
    moves on to the next model in `fallback_models`.
    """

    name = "gemini"
    RETRYABLE = {429, 500, 502, 503, 504}
    ATTEMPTS_PER_MODEL = 2

    def __init__(
        self,
        api_key: str,
        model: str,
        timeout_seconds: float,
        fallback_models: list[str] | None = None,
        thinking_level: str | None = None,
    ):
        if not api_key:
            raise LLMError("GEMINI_API_KEY is not configured. Add it to .env and restart the worker.")
        from google import genai
        from google.genai import types

        self._types = types
        self._client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(
                timeout=int(timeout_seconds * 1000),
                # Retries are handled here, so they're visible and bounded.
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )
        self.model = model
        self.models = [model, *[m for m in (fallback_models or []) if m != model]]
        self.thinking = types.ThinkingConfig(thinking_level=thinking_level) if thinking_level else None

    async def _call_model(self, model: str, call: Callable[[str], Awaitable]):
        from google.genai import errors

        delay = 3.0
        for attempt in range(1, self.ATTEMPTS_PER_MODEL + 1):
            try:
                return await call(model)
            except errors.APIError as exc:
                code = getattr(exc, "code", None)
                if code in self.RETRYABLE:
                    if attempt == self.ATTEMPTS_PER_MODEL:
                        raise _Overloaded(f"{model}: {code}") from exc
                    logger.warning("Gemini %s from %s (attempt %s); retrying in %.0fs", code, model, attempt, delay)
                    await asyncio.sleep(delay)
                    delay = min(delay * 2, 30)
                    continue
                if code == 404:
                    raise _Overloaded(f"{model}: not available for this API key") from exc
                if code in (400, 401, 403):
                    raise LLMError(f"Gemini rejected the request ({code}): {exc.message}") from exc
                raise LLMError(f"Gemini request failed ({code}).") from exc
            except Exception as exc:  # noqa: BLE001
                # Network-level failures (read timeouts, dropped connections)
                # come from the SDK's HTTP layer, not as APIError.
                if not _is_transient_network_error(exc):
                    raise
                # A timeout means the model is saturated: waiting again rarely
                # helps, so move straight to the next model.
                raise _Overloaded(f"{model}: {type(exc).__name__}") from exc
        raise _Overloaded(model)

    async def _with_fallback(self, call: Callable[[str], Awaitable]):
        failures = []
        for model in self.models:
            try:
                return model, await self._call_model(model, call)
            except _Overloaded as exc:
                failures.append(str(exc))
                logger.warning("Falling back from %s", exc)
        raise LLMError("Gemini is unavailable right now (" + "; ".join(failures) + "). Try again shortly.")

    async def generate_structured(self, *, system, prompt, schema, temperature=0.0):
        types = self._types
        config = types.GenerateContentConfig(
            system_instruction=system,
            response_mime_type="application/json",
            response_schema=schema,
            temperature=temperature,
            thinking_config=self.thinking,
        )
        started = time.perf_counter()
        model, response = await self._with_fallback(
            lambda m: self._client.aio.models.generate_content(model=m, contents=prompt, config=config)
        )
        usage_meta = response.usage_metadata
        usage = LLMUsage(
            model=model,
            input_tokens=getattr(usage_meta, "prompt_token_count", 0) or 0,
            # Thinking tokens are billed as output.
            output_tokens=(getattr(usage_meta, "candidates_token_count", 0) or 0)
            + (getattr(usage_meta, "thoughts_token_count", 0) or 0),
            latency_ms=round((time.perf_counter() - started) * 1000),
        )
        # Validate ourselves rather than trusting SDK parsing: malformed output
        # becomes a clear error instead of a partially-filled object.
        try:
            value = schema.model_validate(json.loads(response.text or "{}"))
        except (ValidationError, json.JSONDecodeError) as exc:
            raise LLMError("The model returned output that did not match the expected schema.") from exc
        return StructuredResult(value=value, usage=usage)

    async def stream_text(self, *, system, prompt, temperature=0.2):
        from google.genai import errors

        config = self._types.GenerateContentConfig(
            system_instruction=system, temperature=temperature, thinking_config=self.thinking
        )
        started = time.perf_counter()

        async def open_stream(m: str):
            # The SDK sends the request lazily, so read the first chunk here:
            # errors at the start of a stream then trigger retries/fallback.
            # A model that can't produce its first token quickly is saturated;
            # waiting the full request timeout would stall the user.
            async def start():
                stream = await self._client.aio.models.generate_content_stream(model=m, contents=prompt, config=config)
                return stream, await anext(stream, None)

            return await asyncio.wait_for(start(), timeout=settings.llm_first_token_timeout_seconds)

        # Fallback applies to opening the stream; once tokens flow we stay on that model.
        model, (stream, first) = await self._with_fallback(open_stream)

        async def chunks():
            if first is not None:
                yield first
            async for chunk in stream:
                yield chunk

        usage_meta = None
        try:
            async for chunk in chunks():
                if chunk.usage_metadata is not None:
                    usage_meta = chunk.usage_metadata
                text = chunk.text or ""
                if text:
                    yield StreamChunk(text=text)
        except errors.APIError as exc:
            raise LLMError(f"The answer stream was interrupted ({getattr(exc, 'code', '?')}).") from exc
        except Exception as exc:  # noqa: BLE001
            if _is_transient_network_error(exc):
                raise LLMError("The answer stream was interrupted (network timeout). Try again.") from exc
            raise
        yield StreamChunk(
            usage=LLMUsage(
                model=model,
                input_tokens=getattr(usage_meta, "prompt_token_count", 0) or 0,
                output_tokens=(getattr(usage_meta, "candidates_token_count", 0) or 0)
                + (getattr(usage_meta, "thoughts_token_count", 0) or 0),
                latency_ms=round((time.perf_counter() - started) * 1000),
            )
        )


def estimate_cost_usd(usage: LLMUsage) -> float | None:
    """Cost estimate from configured per-million-token prices; None if unknown."""
    if settings.llm_input_usd_per_mtok is None or settings.llm_output_usd_per_mtok is None:
        return None
    return round(
        usage.input_tokens / 1e6 * settings.llm_input_usd_per_mtok
        + usage.output_tokens / 1e6 * settings.llm_output_usd_per_mtok,
        6,
    )


@lru_cache
def get_llm_provider(purpose: str = "answer") -> LLMProvider:
    """`purpose` is "answer" (chat, comparison) or "extraction" (graph building)."""
    provider = settings.llm_provider.lower()
    if provider == "gemini":
        if purpose == "extraction":
            model, fallbacks = settings.extraction_model, settings.extraction_fallback_models
        else:
            model, fallbacks = settings.llm_model, settings.llm_fallback_models
        return GeminiLLMProvider(
            api_key=settings.gemini_api_key,
            model=model,
            timeout_seconds=settings.llm_timeout_seconds,
            fallback_models=fallbacks,
            thinking_level=(settings.llm_thinking_level or None) if purpose != "extraction" else None,
        )
    raise LLMError(f"Unknown LLM provider '{settings.llm_provider}'.")
