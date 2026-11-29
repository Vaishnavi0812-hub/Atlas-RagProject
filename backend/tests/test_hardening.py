"""Analytics, rate limiting, security headers and production configuration."""

import pytest
from httpx import ASGITransport, AsyncClient
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.routing import Route

from app.core.config import Settings, settings
from app.core.middleware import RequestContextMiddleware
from tests.test_graph import _ws_url
from tests.test_rag import _ask, _corpus, _done

# ---------------------------------------------------------------- analytics


async def test_analytics_reflect_recorded_activity(make_user, make_org, job_queue):
    owner, org, ws = await _corpus(make_user, make_org, job_queue)
    conv_id, events = await _ask(owner, org, ws, "Who supplies the HX-200?", "standard")
    msg = _done(events)
    await _ask(owner, org, ws, "What does Contract 123 cover?", "graph", conv_id=conv_id)
    base = f"{_ws_url(org, ws)}/conversations/{conv_id}/messages/{msg['id']}/feedback"
    assert (await owner.post(base, json={"rating": 1})).status_code == 200

    r = await owner.get(f"{_ws_url(org, ws)}/analytics", params={"days": 7})
    assert r.status_code == 200, r.text
    data = r.json()
    k = data["kpis"]
    assert k["questions"] == 2 and k["answered"] == 2 and k["answer_success_rate"] == 1.0
    assert k["helpful"] == 1 and k["helpful_rate"] == 1.0
    assert k["documents"] == 4 and k["documents_processed"] == 4 and k["ingestion_success_rate"] == 1.0
    assert k["entities"] > 0 and k["relationships"] > 0 and k["chunks"] > 0
    assert k["avg_latency_ms"] is not None and k["active_users"] == 1
    assert {m["mode"]: m["questions"] for m in data["modes"]} == {"graph": 1, "standard": 1}
    assert {"answer", "extraction"} <= {o["operation"] for o in data["operations"]}
    # The daily series covers the window with zero-filled days.
    assert len(data["daily"]) in (7, 8) and sum(d["questions"] for d in data["daily"]) == 2
    assert data["top_documents"] and data["top_documents"][0]["retrievals"] >= 1


async def test_analytics_are_tenant_scoped(make_user, make_org, add_member, job_queue):
    owner, org, ws = await _corpus(make_user, make_org, job_queue)
    url = f"{_ws_url(org, ws)}/analytics"
    viewer = await make_user()
    await add_member(owner, org["id"], viewer, "viewer")
    assert (await viewer.get(url)).status_code == 200
    outsider = await make_user()
    await make_org(outsider)
    assert (await outsider.get(url)).status_code == 404
    assert (await owner.get(url, params={"days": 0})).status_code == 422


# ---------------------------------------------------------------- rate limiting


async def test_ai_requests_are_rate_limited_per_user(make_user, make_org, monkeypatch):
    monkeypatch.setattr(settings, "ai_requests_per_minute", 2)
    owner = await make_user()
    org, ws = await make_org(owner)
    url = f"{_ws_url(org, ws)}/lab/compare"
    # The limit is checked before the request body, so invalid bodies count too.
    assert (await owner.post(url, json={})).status_code == 422
    assert (await owner.post(url, json={})).status_code == 422
    blocked = await owner.post(url, json={})
    assert blocked.status_code == 429 and int(blocked.headers["Retry-After"]) > 0
    # Limits are per user: a colleague is unaffected.
    other = await make_user()
    org2, ws2 = await make_org(other)
    assert (await other.post(f"{_ws_url(org2, ws2)}/lab/compare", json={})).status_code == 422


# ---------------------------------------------------------------- headers & errors


async def test_security_headers_and_request_id(client):
    r = await client.get("/api/v1/health")
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert r.headers["X-Frame-Options"] == "DENY"
    assert "frame-ancestors 'none'" in r.headers["Content-Security-Policy"]
    assert r.headers["Cache-Control"] == "no-store"
    assert len(r.headers["X-Request-ID"]) == 32

    echoed = await client.get("/api/v1/health", headers={"X-Request-ID": "trace-abc-123"})
    assert echoed.headers["X-Request-ID"] == "trace-abc-123"
    # Malformed ids (here, header injection attempts) are replaced, not echoed.
    bad = await client.get("/api/v1/health", headers={"X-Request-ID": "x<script>"})
    assert bad.headers["X-Request-ID"] != "x<script>"


async def test_unhandled_errors_return_generic_message_with_request_id():
    async def boom(request):
        raise RuntimeError("database password is hunter2")

    # Registered the same way as in app.main: inside Starlette's own error layer.
    app = Starlette(routes=[Route("/boom", boom)], middleware=[Middleware(RequestContextMiddleware)])
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get("/boom", headers={"X-Request-ID": "req-00000001"})
    assert r.status_code == 500
    assert r.json() == {"detail": "An unexpected error occurred.", "request_id": "req-00000001"}
    assert "hunter2" not in r.text
    assert r.headers["X-Content-Type-Options"] == "nosniff"


# ---------------------------------------------------------------- production config


def test_production_rejects_development_secrets():
    with pytest.raises(ValueError, match="Unsafe production configuration"):
        Settings(environment="production", _env_file=None)


def test_production_accepts_hardened_configuration():
    s = Settings(
        _env_file=None,
        environment="production",
        jwt_secret="x" * 48,
        database_url="postgresql+asyncpg://atlas:s3cret-value@db:5432/atlas",
        neo4j_password="another-s3cret",
        cors_origins=["https://atlas.example.com"],
    )
    assert s.is_production
