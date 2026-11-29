import logging
import sys

from app.core.config import settings
from app.core.middleware import RequestIdFilter


def configure_logging() -> None:
    level = logging.INFO if settings.is_production else logging.DEBUG
    logging.basicConfig(
        level=level,
        format="%(asctime)s | %(levelname)-7s | %(request_id)s | %(name)s | %(message)s",
        stream=sys.stdout,
    )
    # Every line carries the request id, so one request's logs can be traced
    # across the API (worker jobs log "-").
    for handler in logging.getLogger().handlers:
        handler.addFilter(RequestIdFilter())
    # Keep chatty third-party loggers quiet.
    for noisy in (
        "neo4j", "httpx", "httpcore", "httpx2", "httpcore2", "asyncio", "multipart", "python_multipart",
        "watchfiles", "google_genai", "uvicorn.access",
    ):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    # Informational schema hints (e.g. "property not yet in database" on an empty graph).
    logging.getLogger("neo4j.notifications").setLevel(logging.ERROR)
