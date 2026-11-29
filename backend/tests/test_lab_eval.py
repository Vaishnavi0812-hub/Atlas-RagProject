"""Comparison Lab, evaluation framework and domain insights."""

import pytest

from app.evaluation.metrics import (
    citation_coverage,
    hit_at_k,
    precision_at_k,
    recall_at_k,
    reciprocal_rank,
    retrieval_metrics,
)
from app.insights.queries import _expiry_status, parse_date
from tests.test_graph import DOC_A, DOC_B, DOC_C, DOC_D, _upload, _ws_url
from tests.test_rag import SETTINGS, parse_sse

QUESTION = "Which projects could be affected if Vendor Alpha fails to deliver, and do they have contracts expiring soon?"


# ---------------------------------------------------------------- metric maths


def test_retrieval_metrics_are_exact():
    ranked = ["a", "x", "b", "y"]
    relevant = {"a", "b", "c"}
    assert precision_at_k(ranked, relevant, 3) == pytest.approx(2 / 3)
    assert recall_at_k(ranked, relevant, 3) == pytest.approx(2 / 3)
    assert reciprocal_rank(ranked, relevant) == 1.0
    assert reciprocal_rank(["x", "y", "b"], relevant) == pytest.approx(1 / 3)
    assert reciprocal_rank(["x"], relevant) == 0.0
    assert hit_at_k(["x", "a"], relevant, 1) is False and hit_at_k(["x", "a"], relevant, 2) is True
    # No labelled documents → no retrieval metrics (not a misleading zero).
    assert retrieval_metrics(ranked, set(), 3) == {}


def test_citation_coverage_counts_substantive_sentences():
    answer = "## Summary\nVendor Alpha supplies the HX-200 actuator [1]. Product X uses the actuator in assembly [2].\nIt is the only qualified supplier for this component."
    assert citation_coverage(answer) == pytest.approx(2 / 3, abs=1e-3)
    assert citation_coverage("ok") is None


def test_contract_expiry_dates_and_status():
    from datetime import date

    assert parse_date("31 December 2026") == date(2026, 12, 31)
    assert parse_date("2026-12-31") == date(2026, 12, 31)
    assert parse_date("December 31st, 2026") == date(2026, 12, 31)
    assert parse_date("sometime next year") is None
    today = date(2026, 11, 29)
    assert _expiry_status(date(2026, 12, 31), today)["expiry_status"] == "expiring_soon"
    assert _expiry_status(date(2028, 1, 1), today)["expiry_status"] == "active"
    assert _expiry_status(date(2026, 1, 1), today)["expiry_status"] == "expired"
    assert _expiry_status(None, today)["expiry_status"] == "unknown"


# ---------------------------------------------------------------- fixtures


async def _corpus(make_user, make_org, job_queue):
    owner = await make_user()
    org, ws = await make_org(owner)
    ids = {}
    for name, text in [("doc-a.txt", DOC_A), ("doc-b.txt", DOC_B), ("doc-c.txt", DOC_C), ("doc-d.txt", DOC_D)]:
        ids[name] = await _upload(owner, org, ws, name, text)
    await job_queue.drain()
    return owner, org, ws, ids


# ---------------------------------------------------------------- lab


async def test_comparison_lab_runs_all_modes_on_same_question(make_user, make_org, job_queue):
    owner, org, ws, ids = await _corpus(make_user, make_org, job_queue)
    r = await owner.post(
        f"{_ws_url(org, ws)}/lab/compare",
        json={
            "question": QUESTION,
            "settings": SETTINGS,
            "expected_answer": "Project Delta is affected; Contract 123 expires on 31 December 2026.",
            "expected_document_ids": [ids["doc-b.txt"], ids["doc-c.txt"]],
            "k": 3,
        },
    )
    events = parse_sse(r.text)
    assert events[0] == ("started", {"modes": ["standard", "graph", "hybrid"]})
    results = {d["mode"]: d for e, d in events if e == "result"}
    assert set(results) == {"standard", "graph", "hybrid"}
    for mode, res in results.items():
        assert "error" not in res, res
        assert {"precision_at_k", "recall_at_k", "mrr", "faithfulness", "answer_relevance", "correctness"} <= set(res["scores"])
        assert res["metrics"]["latency_ms"] >= 0 and res["metrics"]["input_tokens"] > 0
    # Different strategies, genuinely different evidence.
    assert results["standard"]["graph"]["facts"] == [] and results["graph"]["graph"]["facts"]
    run_id = events[-1][1]["id"]

    history = (await owner.get(f"{_ws_url(org, ws)}/lab/comparisons")).json()
    assert [h["id"] for h in history] == [run_id]
    detail = (await owner.get(f"{_ws_url(org, ws)}/lab/comparisons/{run_id}")).json()
    assert set(detail["results"]) == {"standard", "graph", "hybrid"}


async def test_comparison_isolates_a_failing_mode(make_user, make_org, job_queue, fake_llm):
    owner, org, ws, _ = await _corpus(make_user, make_org, job_queue)
    fake_llm.fail_answers = True
    r = await owner.post(f"{_ws_url(org, ws)}/lab/compare", json={"question": QUESTION, "modes": ["graph"], "settings": SETTINGS})
    events = parse_sse(r.text)
    result = next(d for e, d in events if e == "result")
    assert "unavailable" in result["error"]
    assert events[-1][0] == "done"


async def test_comparisons_are_private(make_user, make_org, add_member, job_queue):
    owner, org, ws, _ = await _corpus(make_user, make_org, job_queue)
    other = await make_user()
    await add_member(owner, org["id"], other, "admin")
    r = await owner.post(f"{_ws_url(org, ws)}/lab/compare", json={"question": QUESTION, "modes": ["standard"], "settings": SETTINGS})
    run_id = parse_sse(r.text)[-1][1]["id"]
    assert (await other.get(f"{_ws_url(org, ws)}/lab/comparisons")).json() == []
    assert (await other.get(f"{_ws_url(org, ws)}/lab/comparisons/{run_id}")).status_code == 404


# ---------------------------------------------------------------- evaluation


async def _dataset(owner, org, ws, ids):
    base = f"{_ws_url(org, ws)}/evaluation"
    ds = (await owner.post(f"{base}/datasets", json={"name": "Supply chain"})).json()
    for q, a, docs in [
        (QUESTION, "Project Delta, governed by Contract 123 (expires 31 December 2026).", ["doc-b.txt", "doc-c.txt"]),
        ("Who supplies the HX-200?", "Vendor Alpha Components Ltd.", ["doc-a.txt"]),
    ]:
        r = await owner.post(f"{base}/datasets/{ds['id']}/questions", json={"question": q, "expected_answer": a, "expected_document_ids": [ids[d] for d in docs]})
        assert r.status_code == 201, r.text
    return base, ds


async def test_evaluation_run_lifecycle(make_user, make_org, job_queue):
    owner, org, ws, ids = await _corpus(make_user, make_org, job_queue)
    base, ds = await _dataset(owner, org, ws, ids)

    run = await owner.post(f"{base}/runs", json={"dataset_id": ds["id"], "settings": SETTINGS, "k": 2})
    assert run.status_code == 201 and run.json()["status"] == "queued" and run.json()["total"] == 6
    assert await job_queue.drain_evaluations() == ["completed"]

    detail = (await owner.get(f"{base}/runs/{run.json()['id']}")).json()
    assert detail["status"] == "completed" and detail["progress"] == 6
    assert len(detail["results"]) == 6 and not any(r["error"] for r in detail["results"])
    for mode in ("standard", "graph", "hybrid"):
        s = detail["summary"][mode]
        assert s["questions"] == 2 and s["errors"] == 0
        for metric in ("precision_at_k", "recall_at_k", "mrr", "retrieval_success", "faithfulness", "answer_relevance", "correctness"):
            assert s[metric] is not None and 0 <= s[metric] <= 1, (mode, metric)
        assert s["latency_avg_ms"] is not None and s["input_tokens"] > 0

    # Retrieval metrics are recomputable from what was stored.
    result = detail["results"][0]
    relevant = set(result["expected_document_ids"])
    assert result["metrics"]["mrr"] == pytest.approx(reciprocal_rank(result["retrieved_document_ids"], relevant), abs=1e-4)

    # Human evaluation feeds the summary.
    rated = await owner.patch(f"{base}/results/{result['id']}", json={"rating": 4, "note": "Correct but verbose"})
    assert rated.json()["human_rating"] == 4
    summary = (await owner.get(f"{base}/runs/{detail['id']}")).json()["summary"][result["mode"]]
    assert summary["human_rating"] == 4.0 and summary["human_rated"] == 1


async def test_evaluation_permissions_and_validation(make_user, make_org, add_member, job_queue):
    owner, org, ws, ids = await _corpus(make_user, make_org, job_queue)
    viewer = await make_user()
    await add_member(owner, org["id"], viewer, "viewer")
    base, ds = await _dataset(owner, org, ws, ids)
    assert (await viewer.get(f"{base}/datasets/{ds['id']}")).status_code == 200
    assert (await viewer.post(f"{base}/datasets", json={"name": "Nope"})).status_code == 403
    assert (await viewer.post(f"{base}/runs", json={"dataset_id": ds["id"]})).status_code == 403

    # Ground-truth documents must belong to this workspace.
    other_ws = (await owner.post(f"/api/v1/organizations/{org['id']}/workspaces", json={"name": "Other"})).json()
    foreign = await _upload(owner, org, other_ws, "x.txt", "Unrelated.")
    bad = await owner.post(f"{base}/datasets/{ds['id']}/questions", json={"question": "Anything?", "expected_document_ids": [foreign]})
    assert bad.status_code == 400

    empty = (await owner.post(f"{base}/datasets", json={"name": "Empty"})).json()
    assert (await owner.post(f"{base}/runs", json={"dataset_id": empty["id"]})).status_code == 400
    # The sample dataset needs the sample documents.
    assert (await owner.post(f"{base}/datasets/sample")).status_code == 400


# ---------------------------------------------------------------- insights


async def test_vendor_and_contract_insights_follow_the_graph(make_user, make_org, job_queue):
    owner, org, ws, ids = await _corpus(make_user, make_org, job_queue)
    vendors = (await owner.get(f"{_ws_url(org, ws)}/insights/vendors")).json()
    alpha = next(v for v in vendors if v["name"].startswith("Vendor Alpha"))
    item = next(i for i in alpha["items"] if i["name"] == "HX-200")
    assert item["single_source"] is True
    assert "Product X" in {p["name"] for p in item["products"]}
    assert "Project Delta" in {p["name"] for p in alpha["projects"]}
    assert [c["name"] for c in alpha["contracts"]] == ["Contract 123"]
    assert item["evidence"]["filename"] == "doc-a.txt"

    contracts = (await owner.get(f"{_ws_url(org, ws)}/insights/contracts")).json()["contracts"]
    c123 = next(c for c in contracts if c["name"] == "Contract 123")
    assert c123["expiry_date"] == "2026-12-31"
    assert "31 December 2026" in c123["expiry_evidence"]["text"]
    assert {x["name"] for x in c123["covers"]} == {"Project Delta"}

    mallory = await make_user()
    await make_org(mallory)
    assert (await mallory.get(f"{_ws_url(org, ws)}/insights/vendors")).status_code == 404
