"""Retrieval modes, multi-hop answering and conversations."""

import json

from sqlalchemy import select

from app.db.session import SessionLocal
from app.models import AIUsageEvent
from app.rag.engine import NO_CONTEXT_ANSWER
from tests.test_graph import DOC_A, DOC_B, DOC_C, DOC_D, _upload, _ws_url

QUESTION = "Which projects could be affected if Vendor Alpha fails to deliver, and do they have contracts expiring soon?"
# Offline hash embeddings produce lower similarities than a neural model.
SETTINGS = {"score_threshold": 0.0, "top_k": 4}


def parse_sse(body: str) -> list[tuple[str, dict]]:
    events = []
    for block in body.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines() if ": " in line)
        if "event" in lines:
            events.append((lines["event"], json.loads(lines["data"])))
    return events


async def _corpus(make_user, make_org, job_queue, docs=(DOC_A, DOC_B, DOC_C, DOC_D)):
    owner = await make_user()
    org, ws = await make_org(owner)
    for i, text in enumerate(docs):
        await _upload(owner, org, ws, f"doc-{'abcd'[i]}.txt", text)
    await job_queue.drain()
    return owner, org, ws


async def _ask(user, org, ws, question, mode, conv_id=None, settings=SETTINGS):
    base = f"{_ws_url(org, ws)}/conversations"
    if conv_id is None:
        conv_id = (await user.post(base, json={"mode": mode})).json()["id"]
    r = await user.post(f"{base}/{conv_id}/messages", json={"content": question, "mode": mode, "settings": settings})
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("text/event-stream")
    events = parse_sse(r.text)
    return conv_id, events


def _done(events):
    names = [e for e, _ in events]
    assert names[0] == "retrieval" and names[-1] == "done", names
    return events[-1][1]["message"]


async def test_standard_rag_is_vector_only(make_user, make_org, job_queue, fake_llm):
    owner, org, ws = await _corpus(make_user, make_org, job_queue)
    _, events = await _ask(owner, org, ws, QUESTION, "standard")
    msg = _done(events)
    assert [s["name"] for s in msg["steps"]] == ["embed", "vector_search", "rerank"]
    assert msg["graph"]["facts"] == []
    assert msg["sources"] and all(s["origins"] == ["vector"] for s in msg["sources"])
    assert msg["status"] == "complete" and msg["content"].startswith("Based on the documents [1]")
    # Tokens streamed incrementally and reassembled into the saved message.
    assert "".join(d["text"] for e, d in events if e == "token") == msg["content"]
    assert [s["cited"] for s in msg["sources"][:2]] == [True, True]


async def test_graph_rag_follows_multi_hop_chain_with_citable_facts(make_user, make_org, job_queue):
    owner, org, ws = await _corpus(make_user, make_org, job_queue)
    _, events = await _ask(owner, org, ws, QUESTION, "graph")
    msg = _done(events)
    steps = [s["name"] for s in msg["steps"]]
    assert steps[:2] == ["analyse", "link"] and "traverse" in steps and "vector_search" not in steps
    assert any(e["name"].startswith("Vendor Alpha") for e in msg["graph"]["entities"])

    facts = {(f["source"]["name"], f["type"], f["target"]["name"]) for f in msg["graph"]["facts"]}
    # Four hops across three documents: vendor → component → product ← project → contract.
    assert ("Vendor Alpha Components Ltd.", "SUPPLIES", "HX-200") in facts
    assert ("HX-200", "PART_OF", "Product X") in facts
    assert ("Project Delta", "USES", "Product X") in facts
    assert ("Project Delta", "GOVERNED_BY", "Contract 123") in facts
    # Every fact given to the model cites a real source passage...
    assert all(f["source_index"] for f in msg["graph"]["facts"])
    assert all(s["origins"] == ["graph"] for s in msg["sources"])
    # ...and those facts are exactly what the answer model received.
    assert "Project Delta (Project) —GOVERNED_BY→ Contract 123 (Contract)" in msg["content"]
    path = msg["graph"]["paths"][0]
    assert path[0]["name"].startswith("Vendor Alpha")


async def test_hybrid_fuses_vector_and_graph_evidence(make_user, make_org, job_queue):
    owner, org, ws = await _corpus(make_user, make_org, job_queue)
    _, events = await _ask(owner, org, ws, QUESTION, "hybrid", settings={**SETTINGS, "vector_weight": 0.5})
    msg = _done(events)
    steps = [s["name"] for s in msg["steps"]]
    assert {"vector_search", "traverse", "fuse"} <= set(steps)
    origins = {o for s in msg["sources"] for o in s["origins"]}
    assert origins == {"vector", "graph"}
    assert msg["graph"]["facts"]
    assert msg["metrics"]["sources"] == len(msg["sources"])


async def test_modes_retrieve_differently(make_user, make_org, job_queue):
    owner, org, ws = await _corpus(make_user, make_org, job_queue)
    results = {}
    for mode in ("standard", "graph", "hybrid"):
        _, events = await _ask(owner, org, ws, QUESTION, mode)
        results[mode] = _done(events)
    assert len({tuple(s["name"] for s in m["steps"]) for m in results.values()}) == 3
    assert results["standard"]["graph"]["facts"] == [] and results["graph"]["graph"]["facts"]


async def test_no_relevant_evidence_means_no_model_call(make_user, make_org, job_queue, fake_llm):
    owner = await make_user()
    org, ws = await make_org(owner)
    _, events = await _ask(owner, org, ws, "What does Contract 999 say?", "graph")
    msg = _done(events)
    assert msg["content"] == NO_CONTEXT_ANSWER
    assert msg["sources"] == [] and fake_llm.answers == 0


async def test_follow_up_question_is_rewritten_with_history(make_user, make_org, job_queue):
    owner, org, ws = await _corpus(make_user, make_org, job_queue)
    conv_id, events = await _ask(owner, org, ws, "Which contract governs Project Delta?", "graph")
    _done(events)
    _, events = await _ask(owner, org, ws, "When does that contract expire?", "graph", conv_id=conv_id)
    msg = _done(events)
    assert msg["question"] == "When does Contract 123 expire?"
    assert any(e["name"] == "Contract 123" for e in msg["graph"]["entities"])
    assert any(f["type"] == "EXPIRES_ON" for f in msg["graph"]["facts"])

    messages = (await owner.get(f"{_ws_url(org, ws)}/conversations/{conv_id}/messages")).json()
    assert [m["role"] for m in messages] == ["user", "assistant", "user", "assistant"]


async def test_followups_feedback_regenerate_and_usage(make_user, make_org, job_queue):
    owner, org, ws = await _corpus(make_user, make_org, job_queue)
    conv_id, events = await _ask(owner, org, ws, QUESTION, "hybrid")
    msg = _done(events)
    assert msg["followups"] == ["What does Contract 123 cover?", "Who supplies the HX-200?"]
    assert msg["metrics"]["latency_ms"] >= msg["metrics"]["retrieval_ms"]

    base = f"{_ws_url(org, ws)}/conversations/{conv_id}/messages/{msg['id']}"
    assert (await owner.post(f"{base}/feedback", json={"rating": 1})).json() == {"feedback": 1}

    r = await owner.post(f"{base}/regenerate", json={"mode": "graph", "settings": SETTINGS})
    assert r.status_code == 200, r.text
    regenerated = _done(parse_sse(r.text))
    assert regenerated["id"] == msg["id"] and regenerated["mode"] == "graph"
    assert regenerated["feedback"] is None  # feedback applied to the previous answer

    async with SessionLocal() as db:
        ops = {u.operation for u in (await db.scalars(select(AIUsageEvent))).all()}
    assert {"answer", "query_analysis", "follow_ups"} <= ops


async def test_llm_failure_is_reported_and_saved(make_user, make_org, job_queue, fake_llm):
    owner, org, ws = await _corpus(make_user, make_org, job_queue, docs=(DOC_A,))
    fake_llm.fail_answers = True
    conv_id, events = await _ask(owner, org, ws, "Who supplies the HX-200?", "standard")
    assert events[-1][0] == "error" and "unavailable" in events[-1][1]["message"]
    messages = (await owner.get(f"{_ws_url(org, ws)}/conversations/{conv_id}/messages")).json()
    assert messages[-1]["status"] == "error"


async def test_conversations_are_private(make_user, make_org, add_member, job_queue):
    owner, org, ws = await _corpus(make_user, make_org, job_queue, docs=(DOC_A,))
    colleague = await make_user()
    await add_member(owner, org["id"], colleague, "admin")
    conv_id, _ = await _ask(owner, org, ws, "Who supplies the HX-200?", "standard")
    base = f"{_ws_url(org, ws)}/conversations"

    # Even an admin can't read another member's conversations.
    assert (await colleague.get(base)).json() == []
    assert (await colleague.get(f"{base}/{conv_id}/messages")).status_code == 404
    assert (await colleague.delete(f"{base}/{conv_id}")).status_code == 404
    # Viewers and admins can hold their own conversations.
    _, events = await _ask(colleague, org, ws, "Who supplies the HX-200?", "standard")
    _done(events)

    mallory = await make_user()
    await make_org(mallory)
    assert (await mallory.get(base)).status_code == 404

    renamed = await owner.patch(f"{base}/{conv_id}", json={"title": "Supplier check"})
    assert renamed.json()["title"] == "Supplier check"
    assert (await owner.delete(f"{base}/{conv_id}")).status_code == 204
    assert (await owner.get(f"{base}/{conv_id}/messages")).status_code == 404


async def test_retrieval_settings_are_bounded(make_user, make_org, job_queue):
    owner = await make_user()
    org, ws = await make_org(owner)
    base = f"{_ws_url(org, ws)}/conversations"
    conv_id = (await owner.post(base, json={})).json()["id"]
    r = await owner.post(f"{base}/{conv_id}/messages", json={"content": "x", "mode": "graph", "settings": {"graph_depth": 50}})
    assert r.status_code == 422
