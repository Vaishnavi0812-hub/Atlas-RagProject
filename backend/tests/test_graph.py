"""End-to-end knowledge-graph tests: the multi-document dependency chain.

    Doc A: Vendor Alpha supplies the HX-200; the HX-200 is part of Product X.
    Doc B: Product X is used in Project Delta.
    Doc C: Project Delta is governed by Contract 123, which expires 31 Dec 2026.
    Doc D: mentions "Vendor Alpha" by its short name.
"""

from sqlalchemy import func, select

from app.db.neo4j import get_neo4j_driver
from app.db.session import SessionLocal
from app.models import AIUsageEvent, EntityMention, RelationshipEvidence

API = "/api/v1/organizations"

DOC_A = (
    "Supply note. Vendor Alpha Components Ltd. supplies the HX-200 hydraulic actuator. "
    "The HX-200 is part of Product X, the rail-switching unit."
)
DOC_B = "Deployment record. Product X is used in Project Delta on the freight corridor."
DOC_C = "Contract summary. Project Delta is governed by Contract 123. Contract 123 expires on 31 December 2026."
DOC_D = "Risk memo. Vendor Alpha has delivered late twice this year."


def _ws_url(org, ws):
    return f"{API}/{org['id']}/workspaces/{ws['id']}"


async def _upload(user, org, ws, name, text):
    r = await user.post(f"{_ws_url(org, ws)}/documents", files=[("files", (name, text.encode(), "text/plain"))])
    assert r.status_code == 201, r.text
    return r.json()["documents"][0]["id"]


async def _graph_nodes(ws_id):
    async with get_neo4j_driver().session() as s:
        result = await s.run("MATCH (e:Entity {workspace_id: $ws}) RETURN e.name AS name, e.document_ids AS docs", ws=ws_id)
        return {r["name"]: r["docs"] async for r in result}


async def _setup(make_user, make_org, job_queue, docs=("A", "B", "C", "D")):
    owner = await make_user()
    org, ws = await make_org(owner)
    texts = {"A": DOC_A, "B": DOC_B, "C": DOC_C, "D": DOC_D}
    ids = {k: await _upload(owner, org, ws, f"doc-{k.lower()}.txt", texts[k]) for k in docs}
    assert set(await job_queue.drain()) == {"completed"}
    return owner, org, ws, ids


async def _search_id(user, org, ws, q):
    hits = (await user.get(f"{_ws_url(org, ws)}/graph/search", params={"q": q})).json()
    assert hits, f"no entity matching {q}"
    return hits[0]["id"]


async def test_pipeline_builds_tenant_scoped_graph(make_user, make_org, job_queue):
    owner, org, ws, ids = await _setup(make_user, make_org, job_queue)
    nodes = await _graph_nodes(ws["id"])
    assert set(nodes) == {
        "Vendor Alpha Components Ltd.", "HX-200", "Product X", "Project Delta", "Contract 123", "31 December 2026",
    }
    # Shared entities accumulate provenance from every document that mentions them.
    assert sorted(nodes["Product X"]) == sorted([ids["A"], ids["B"]])
    # The short name in doc D resolved to the existing vendor instead of a new node.
    assert sorted(nodes["Vendor Alpha Components Ltd."]) == sorted([ids["A"], ids["D"]])

    doc_a = (await owner.get(f"{_ws_url(org, ws)}/documents/{ids['A']}")).json()
    assert doc_a["entity_count"] == 3 and doc_a["relationship_count"] == 2
    graph_event = doc_a["jobs"][0]["events"][-1]
    assert graph_event["stage"] == "graph" and "3 entities" in graph_event["detail"]

    stats = (await owner.get(f"{_ws_url(org, ws)}/graph/stats")).json()
    assert stats["entities"] == 6
    assert stats["relationship_types"] == {"SUPPLIES": 1, "PART_OF": 1, "USES": 1, "GOVERNED_BY": 1, "EXPIRES_ON": 1}

    async with SessionLocal() as db:
        usage = (await db.scalars(select(AIUsageEvent).where(AIUsageEvent.document_id == ids["A"]))).all()
    assert {u.operation for u in usage} == {"embedding", "extraction"}
    extraction = next(u for u in usage if u.operation == "extraction")
    assert extraction.input_tokens > 0 and extraction.model == "fake-extractor"


async def test_multi_hop_path_across_documents(make_user, make_org, job_queue):
    owner, org, ws, _ = await _setup(make_user, make_org, job_queue)
    vendor = await _search_id(owner, org, ws, "vendor alpha")
    contract = await _search_id(owner, org, ws, "contract 123")
    r = await owner.get(f"{_ws_url(org, ws)}/graph/paths", params={"source": vendor, "target": contract})
    paths = r.json()["paths"]
    assert len(paths) == 1
    path = paths[0]
    assert [n["name"] for n in path["nodes"]] == [
        "Vendor Alpha Components Ltd.", "HX-200", "Product X", "Project Delta", "Contract 123",
    ]
    assert [e["type"] for e in path["edges"]] == ["SUPPLIES", "PART_OF", "USES", "GOVERNED_BY"]

    # Every hop is backed by verbatim evidence from a real document.
    uses = next(e for e in path["edges"] if e["type"] == "USES")
    evidence = (await owner.get(f"{_ws_url(org, ws)}/graph/relationships/{uses['id']}")).json()
    assert evidence["source_entity"]["name"] == "Project Delta"
    assert [e["filename"] for e in evidence["evidence"]] == ["doc-b.txt"]
    assert "Product X is used in Project Delta" in evidence["evidence"][0]["evidence"]


async def test_entity_detail_and_neighborhood(make_user, make_org, job_queue):
    owner, org, ws, ids = await _setup(make_user, make_org, job_queue)
    product = await _search_id(owner, org, ws, "product x")
    detail = (await owner.get(f"{_ws_url(org, ws)}/graph/entities/{product}")).json()
    assert detail["type"] == "Product"
    assert {r["type"] for r in detail["incoming"]} == {"PART_OF", "USES"}
    assert {d["filename"] for d in detail["documents"]} == {"doc-a.txt", "doc-b.txt"}
    assert all(m["evidence"] for m in detail["mentions"])

    one_hop = (await owner.get(f"{_ws_url(org, ws)}/graph/entities/{product}/neighborhood")).json()
    assert {n["name"] for n in one_hop["nodes"]} == {"Product X", "HX-200", "Project Delta"}
    two_hops = (await owner.get(f"{_ws_url(org, ws)}/graph/entities/{product}/neighborhood", params={"depth": 2})).json()
    assert {"Vendor Alpha Components Ltd.", "Contract 123"} <= {n["name"] for n in two_hops["nodes"]}

    overview = (await owner.get(f"{_ws_url(org, ws)}/graph/overview", params={"types": "Project,Contract"})).json()
    assert {n["type"] for n in overview["nodes"]} == {"Project", "Contract"}


async def test_deleting_a_document_removes_only_what_it_alone_supported(make_user, make_org, job_queue):
    owner, org, ws, ids = await _setup(make_user, make_org, job_queue)
    assert (await owner.delete(f"{_ws_url(org, ws)}/documents/{ids['B']}")).status_code == 204

    nodes = await _graph_nodes(ws["id"])
    # Product X and Project Delta are still supported by docs A and C...
    assert nodes["Product X"] == [ids["A"]]
    assert nodes["Project Delta"] == [ids["C"]]
    # ...but the USES relationship came only from doc B, so the chain is broken.
    stats = (await owner.get(f"{_ws_url(org, ws)}/graph/stats")).json()
    assert "USES" not in stats["relationship_types"]
    vendor = await _search_id(owner, org, ws, "vendor alpha")
    contract = await _search_id(owner, org, ws, "contract 123")
    r = await owner.get(f"{_ws_url(org, ws)}/graph/paths", params={"source": vendor, "target": contract})
    assert r.json()["paths"] == []

    # Deleting doc C removes the entities only it mentioned.
    await owner.delete(f"{_ws_url(org, ws)}/documents/{ids['C']}")
    nodes = await _graph_nodes(ws["id"])
    assert "Contract 123" not in nodes and "31 December 2026" not in nodes and "Project Delta" not in nodes
    async with SessionLocal() as db:
        orphans = await db.scalar(
            select(func.count()).select_from(RelationshipEvidence).where(RelationshipEvidence.document_id == ids["C"])
        )
    assert orphans == 0


async def test_reprocessing_does_not_duplicate_the_graph(make_user, make_org, job_queue):
    owner, org, ws, ids = await _setup(make_user, make_org, job_queue, docs=("A", "B"))
    before = await _graph_nodes(ws["id"])
    async with SessionLocal() as db:
        mentions_before = await db.scalar(select(func.count()).select_from(EntityMention))
    await owner.post(f"{_ws_url(org, ws)}/documents/{ids['A']}/reprocess")
    await job_queue.drain()
    after = await _graph_nodes(ws["id"])
    assert set(after) == set(before)
    async with SessionLocal() as db:
        assert await db.scalar(select(func.count()).select_from(EntityMention)) == mentions_before
    stats = (await owner.get(f"{_ws_url(org, ws)}/graph/stats")).json()
    assert stats["relationship_types"]["SUPPLIES"] == 1


async def test_fabricated_relationships_never_reach_the_graph(make_user, make_org, job_queue, fake_llm):
    fake_llm.fabricate = True
    owner, org, ws, ids = await _setup(make_user, make_org, job_queue, docs=("A",))
    stats = (await owner.get(f"{_ws_url(org, ws)}/graph/stats")).json()
    assert "DEPENDS_ON" not in stats["relationship_types"]
    detail = (await owner.get(f"{_ws_url(org, ws)}/documents/{ids['A']}")).json()
    assert "ungrounded item" in detail["jobs"][0]["events"][-2]["detail"]


async def test_llm_outage_fails_document_and_leaves_no_graph(make_user, make_org, job_queue, fake_llm):
    fake_llm.fail_all = True
    owner = await make_user()
    org, ws = await make_org(owner)
    doc_id = await _upload(owner, org, ws, "doc-a.txt", DOC_A)
    assert await job_queue.drain() == ["failed"]
    doc = (await owner.get(f"{_ws_url(org, ws)}/documents/{doc_id}")).json()
    assert "unavailable" in doc["error"]
    assert await _graph_nodes(ws["id"]) == {}

    fake_llm.fail_all = False
    await owner.post(f"{_ws_url(org, ws)}/documents/{doc_id}/reprocess")
    assert await job_queue.drain() == ["completed"]
    assert "Product X" in await _graph_nodes(ws["id"])


async def test_graph_is_isolated_between_workspaces_and_tenants(make_user, make_org, job_queue):
    owner, org, ws, ids = await _setup(make_user, make_org, job_queue, docs=("A",))
    other_ws = (await owner.post(f"{API}/{org['id']}/workspaces", json={"name": "Other"})).json()
    await _upload(owner, org, other_ws, "doc-a.txt", DOC_A)
    await job_queue.drain()
    # Same facts in another workspace become separate nodes.
    a_vendor = await _search_id(owner, org, ws, "vendor alpha")
    b_vendor = await _search_id(owner, org, other_ws, "vendor alpha")
    assert a_vendor != b_vendor
    assert (await owner.get(f"{_ws_url(org, other_ws)}/graph/entities/{a_vendor}")).status_code == 404

    mallory = await make_user()
    m_org, m_ws = await make_org(mallory)
    assert (await mallory.get(f"{_ws_url(org, ws)}/graph/overview")).status_code == 404
    assert (await mallory.get(f"{_ws_url(m_org, m_ws)}/graph/entities/{a_vendor}")).status_code == 404
    assert (await mallory.get(f"{_ws_url(m_org, m_ws)}/graph/search", params={"q": "vendor"})).json() == []
