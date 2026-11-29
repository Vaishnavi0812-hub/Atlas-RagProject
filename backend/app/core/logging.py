import logging
import sys

from app.core.config import settings


def configure_logging() -> None:
    level = logging.INFO if settings.is_production else logging.DEBUG
    logging.basicConfig(
        level=level,
        format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
        stream=sys.stdout,
    )
    # Keep chatty third-party loggers quiet.
    for noisy in (
        "neo4j", "httpx", "httpcore", "httpx2", "httpcore2", "asyncio", "multipart", "python_multipart",
        "watchfiles", "google_genai",
    ):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    # Informational schema hints (e.g. "property not yet in database" on an empty graph).
    logging.getLogger("neo4j.notifications").setLevel(logging.ERROR)
