"""Request context, security headers and access logging.

Written as plain ASGI middleware (not BaseHTTPMiddleware) so streamed
responses such as answer tokens pass through without buffering.
"""

import json
import logging
import re
import time
import uuid
from contextvars import ContextVar

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import settings

request_id_var: ContextVar[str] = ContextVar("request_id", default="-")
access_logger = logging.getLogger("atlas.access")
error_logger = logging.getLogger("atlas.errors")

_VALID_REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")
# Documentation pages load their own scripts and styles; everything else is JSON.
_DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")
_QUIET_PATHS = ("/api/v1/health",)

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
}
API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"


class RequestIdFilter(logging.Filter):
    """Adds the current request id to every log record."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id_var.get()
        return True


class RequestContextMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        incoming = dict(scope.get("headers") or []).get(b"x-request-id", b"").decode("latin-1")
        request_id = incoming if _VALID_REQUEST_ID.match(incoming) else uuid.uuid4().hex
        token = request_id_var.set(request_id)
        path: str = scope.get("path", "")
        started = time.perf_counter()
        status_code = 500
        started_response = False

        async def send_with_headers(message: Message) -> None:
            nonlocal status_code, started_response
            if message["type"] == "http.response.start":
                started_response = True
                status_code = message["status"]
                headers = MutableHeaders(scope=message)
                headers["X-Request-ID"] = request_id
                for name, value in SECURITY_HEADERS.items():
                    headers.setdefault(name, value)
                if not path.endswith(_DOCS_PATHS):
                    headers.setdefault("Content-Security-Policy", API_CSP)
                    # API responses carry tenant data: never cache them in shared caches.
                    headers.setdefault("Cache-Control", "no-store")
                if settings.is_production:
                    headers.setdefault("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
            await send(message)

        try:
            await self.app(scope, receive, send_with_headers)
        except Exception:
            # Log the details server-side; the client gets a generic message
            # plus the request id to quote when reporting the problem.
            error_logger.exception("Unhandled error on %s %s", scope.get("method"), path)
            if started_response:
                raise
            body = json.dumps({"detail": "An unexpected error occurred.", "request_id": request_id}).encode()
            await send_with_headers(
                {
                    "type": "http.response.start",
                    "status": 500,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
                }
            )
            await send({"type": "http.response.body", "body": body})
        finally:
            if path not in _QUIET_PATHS:
                access_logger.info(
                    "%s %s %s %.0fms",
                    scope.get("method", "-"),
                    path,
                    status_code,
                    (time.perf_counter() - started) * 1000,
                )
            request_id_var.reset(token)
