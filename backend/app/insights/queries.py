"""Domain intelligence: vendor dependencies, contracts, compliance, financials.

These are structured views over the same knowledge graph and evidence the
GraphRAG engine uses, not separate data stores. Every value shown carries
the passage it came from. Nothing here is inferred beyond what the graph
records: missing dates or amounts are reported as missing.

Relationship direction from LLM extraction is not perfectly reliable (one
document may say "Product X depends on Project Delta"), so dependency links
are matched undirected but restricted to dependency-type relationships.
"""

import json
import re
import uuid
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.neo4j import get_neo4j_driver
from app.models import Document, DocumentChunk, EntityMention, RelationshipEvidence

EXPIRING_SOON_DAYS = 180


async def _run(query: str, **params) -> list[dict]:
    async with get_neo4j_driver().session() as session:
        result = await session.run(query, **params)
        return [r.data() async for r in result]


def _props(node: dict) -> dict:
    try:
        return json.loads(node.get("properties_json") or "{}")
    except (TypeError, json.JSONDecodeError):
        return {}


# ---------------------------------------------------------------- evidence


async def relationship_evidence(db: AsyncSession, ws: uuid.UUID, rel_ids: set[str]) -> dict[str, dict]:
    """Best supporting passage for each relationship id."""
    ids = [uuid.UUID(r) for r in rel_ids if r]
    if not ids:
        return {}
    rows = await db.execute(
        select(RelationshipEvidence, Document.filename, DocumentChunk.page_number, DocumentChunk.chunk_index)
        .join(Document, Document.id == RelationshipEvidence.document_id)
        .join(DocumentChunk, DocumentChunk.id == RelationshipEvidence.chunk_id)
        .where(RelationshipEvidence.workspace_id == ws, RelationshipEvidence.relationship_id.in_(ids))
        .order_by(RelationshipEvidence.confidence.desc())
    )
    out: dict[str, dict] = {}
    for ev, filename, page, chunk_index in rows.all():
        out.setdefault(str(ev.relationship_id), _evidence(ev.evidence, ev.document_id, ev.chunk_id, filename, page, chunk_index))
    return out


async def entity_evidence(db: AsyncSession, ws: uuid.UUID, entity_ids: set[str]) -> dict[str, dict]:
    ids = [uuid.UUID(e) for e in entity_ids if e]
    if not ids:
        return {}
    rows = await db.execute(
        select(EntityMention, Document.filename, DocumentChunk.page_number, DocumentChunk.chunk_index)
        .join(Document, Document.id == EntityMention.document_id)
        .join(DocumentChunk, DocumentChunk.id == EntityMention.chunk_id)
        .where(EntityMention.workspace_id == ws, EntityMention.entity_id.in_(ids))
        .order_by(EntityMention.confidence.desc())
    )
    out: dict[str, dict] = {}
    for m, filename, page, chunk_index in rows.all():
        out.setdefault(str(m.entity_id), _evidence(m.evidence, m.document_id, m.chunk_id, filename, page, chunk_index))
    return out


def _evidence(text, document_id, chunk_id, filename, page, chunk_index) -> dict:
    return {"text": text, "document_id": str(document_id), "chunk_id": str(chunk_id), "filename": filename,
            "page_number": page, "chunk_index": chunk_index}


# ---------------------------------------------------------------- vendors


async def vendor_dependencies(db: AsyncSession, ws: uuid.UUID) -> list[dict[str, Any]]:
    rows = await _run(
        """
        MATCH (v:Entity {workspace_id: $ws})-[r:SUPPLIES|MANUFACTURES]->(i:Entity {workspace_id: $ws})
        WHERE v.type_group = 'organization'
        WITH v, i, collect(r.id) AS rel_ids, collect(DISTINCT type(r)) AS rels
        OPTIONAL MATCH (i)-[:PART_OF|USES|DEPENDS_ON]-(p:Entity {workspace_id: $ws})
        WHERE p.type IN ['Product', 'Component', 'Asset', 'Service', 'Technology']
        WITH v, i, rel_ids, rels, collect(DISTINCT p) AS products
        WITH v, i, rel_ids, rels, products, [i] + products AS things
        UNWIND things AS t
        OPTIONAL MATCH (t)-[:USES|DEPENDS_ON|PART_OF|ASSOCIATED_WITH]-(proj:Entity {workspace_id: $ws, type: 'Project'})
        WITH v, i, rel_ids, rels, products, collect(DISTINCT proj) AS projects
        OPTIONAL MATCH (other:Entity {workspace_id: $ws})-[:SUPPLIES|MANUFACTURES]->(i)
        WHERE other.type_group = 'organization'
        WITH v, i, rel_ids, rels, products, projects, count(DISTINCT other) AS suppliers
        RETURN v {.id, .name, .type} AS vendor, i {.id, .name, .type} AS item, rel_ids, rels,
               [p IN products | p {.id, .name, .type}] AS products,
               [p IN projects | p {.id, .name, .type}] AS projects, suppliers
        """,
        ws=str(ws),
    )
    project_ids = {p["id"] for r in rows for p in r["projects"]}
    contracts = await _contracts_for(ws, project_ids)
    evidence = await relationship_evidence(db, ws, {rid for r in rows for rid in r["rel_ids"]})

    vendors: dict[str, dict] = {}
    for r in rows:
        v = vendors.setdefault(r["vendor"]["id"], {**r["vendor"], "items": [], "projects": {}, "contracts": {}})
        v["items"].append({
            **r["item"],
            "relation": r["rels"],
            "single_source": r["suppliers"] <= 1,
            "products": r["products"],
            "projects": r["projects"],
            "evidence": next((evidence[x] for x in r["rel_ids"] if x in evidence), None),
        })
        for p in r["projects"]:
            v["projects"][p["id"]] = p
            for c in contracts.get(p["id"], []):
                v["contracts"][c["id"]] = {**c, "via_project": p["name"]}
    out = []
    for v in vendors.values():
        v["projects"] = list(v["projects"].values())
        v["contracts"] = list(v["contracts"].values())
        v["single_source_items"] = sum(1 for i in v["items"] if i["single_source"])
        out.append(v)
    out.sort(key=lambda v: (len(v["projects"]), v["single_source_items"], len(v["items"])), reverse=True)
    return out


async def _contracts_for(ws: uuid.UUID, project_ids: set[str]) -> dict[str, list[dict]]:
    if not project_ids:
        return {}
    rows = await _run(
        """
        MATCH (p:Entity {workspace_id: $ws})-[:GOVERNED_BY|ASSOCIATED_WITH|PARTY_TO|DEPENDS_ON]-(c:Entity {workspace_id: $ws, type: 'Contract'})
        WHERE p.id IN $ids
        OPTIONAL MATCH (c)-[:EXPIRES_ON]-(d:Entity {workspace_id: $ws})
        RETURN p.id AS project, c {.id, .name} AS contract, collect(d {.name, .properties_json}) AS dates
        """,
        ws=str(ws), ids=sorted(project_ids),
    )
    out: dict[str, list[dict]] = {}
    for r in rows:
        expiry = _first_date(r["dates"])
        out.setdefault(r["project"], []).append({**r["contract"], **_expiry_status(expiry)})
    return out


# ---------------------------------------------------------------- contracts

_DATE_FORMATS = ("%Y-%m-%d", "%d %B %Y", "%B %d, %Y", "%d %b %Y", "%b %d, %Y", "%d/%m/%Y")


def parse_date(value: str | None) -> date | None:
    if not value:
        return None
    text = re.sub(r"(\d)(st|nd|rd|th)\b", r"\1", value.strip())
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def _first_date(nodes: list[dict]) -> date | None:
    for n in nodes:
        if not n:
            continue
        parsed = parse_date(_props(n).get("iso_date")) or parse_date(n.get("name"))
        if parsed:
            return parsed
    return None


def _expiry_status(expiry: date | None, today: date | None = None) -> dict:
    if expiry is None:
        return {"expiry_date": None, "days_to_expiry": None, "expiry_status": "unknown"}
    today = today or datetime.now(UTC).date()
    days = (expiry - today).days
    status = "expired" if days < 0 else "expiring_soon" if days <= EXPIRING_SOON_DAYS else "active"
    return {"expiry_date": expiry.isoformat(), "days_to_expiry": days, "expiry_status": status}


async def contracts(db: AsyncSession, ws: uuid.UUID) -> list[dict[str, Any]]:
    rows = await _run(
        """
        MATCH (c:Entity {workspace_id: $ws, type: 'Contract'})
        OPTIONAL MATCH (c)-[er:EXPIRES_ON]-(d:Entity {workspace_id: $ws})
        WITH c, collect(DISTINCT d {.name, .properties_json}) AS dates, collect(DISTINCT er.id) AS expiry_rels
        OPTIONAL MATCH (c)-[vr:HAS_VALUE]-(v:Entity {workspace_id: $ws, type: 'FinancialFigure'})
        WITH c, dates, expiry_rels, collect(DISTINCT v {.id, .name, .properties_json}) AS values, collect(DISTINCT vr.id) AS value_rels
        OPTIONAL MATCH (party:Entity {workspace_id: $ws})-[:PARTY_TO|SIGNED_WITH]-(c)
        WHERE party.type_group = 'organization'
        WITH c, dates, expiry_rels, values, value_rels, collect(DISTINCT party {.id, .name, .type}) AS parties
        OPTIONAL MATCH (x:Entity {workspace_id: $ws})-[:GOVERNED_BY|ASSOCIATED_WITH]-(c)
        WHERE x.type IN ['Project', 'Product', 'Service', 'Asset']
        RETURN c {.id, .name, .description, .document_ids} AS contract, dates, expiry_rels, values, value_rels, parties,
               collect(DISTINCT x {.id, .name, .type}) AS covers
        """,
        ws=str(ws),
    )
    evidence = await relationship_evidence(db, ws, {r for row in rows for r in row["expiry_rels"] + row["value_rels"]})
    out = []
    for row in rows:
        c = row["contract"]
        expiry = _first_date(row["dates"])
        out.append({
            "id": c["id"],
            "name": c["name"],
            "description": c.get("description"),
            "document_count": len(c.get("document_ids") or []),
            **_expiry_status(expiry),
            "expiry_evidence": next((evidence[r] for r in row["expiry_rels"] if r in evidence), None),
            "values": [{"id": v["id"], "name": v["name"], **_props(v)} for v in row["values"]],
            "value_evidence": next((evidence[r] for r in row["value_rels"] if r in evidence), None),
            "parties": row["parties"],
            "covers": row["covers"],
        })
    order = {"expired": 0, "expiring_soon": 1, "active": 2, "unknown": 3}
    out.sort(key=lambda c: (order[c["expiry_status"]], c["days_to_expiry"] if c["days_to_expiry"] is not None else 10**6))
    return out


# ---------------------------------------------------------------- compliance


async def compliance(db: AsyncSession, ws: uuid.UUID) -> list[dict[str, Any]]:
    rows = await _run(
        """
        MATCH (g:Entity {workspace_id: $ws}) WHERE g.type IN ['Regulation', 'Policy']
        OPTIONAL MATCH (x:Entity {workspace_id: $ws})-[r]-(g) WHERE type(r) <> 'POSSIBLE_DUPLICATE'
        RETURN g {.id, .name, .type, .description, .document_ids} AS rule,
               collect(DISTINCT CASE WHEN x IS NULL THEN NULL ELSE {id: x.id, name: x.name, type: x.type, relation: type(r), rel_id: r.id} END) AS links
        """,
        ws=str(ws),
    )
    doc_ids = {d for r in rows for d in (r["rule"].get("document_ids") or [])}
    filenames = dict((await db.execute(select(Document.id, Document.filename).where(Document.id.in_([uuid.UUID(d) for d in doc_ids])))).all()) if doc_ids else {}
    mention = await entity_evidence(db, ws, {r["rule"]["id"] for r in rows})
    out = []
    for r in rows:
        links = [link for link in r["links"] if link]
        out.append({
            **{k: r["rule"].get(k) for k in ("id", "name", "type", "description")},
            "governs": [link for link in links if link["relation"] == "GOVERNED_BY"],
            "responsible": [link for link in links if link["relation"] == "RESPONSIBLE_FOR" or link["type"] == "Department"],
            "related": [link for link in links if link["relation"] not in ("GOVERNED_BY", "RESPONSIBLE_FOR") and link["type"] != "Department"],
            "documents": [{"id": d, "filename": filenames.get(uuid.UUID(d))} for d in (r["rule"].get("document_ids") or []) if uuid.UUID(d) in filenames],
            "evidence": mention.get(r["rule"]["id"]),
        })
    out.sort(key=lambda g: (len(g["governs"]) + len(g["responsible"]), len(g["documents"])), reverse=True)
    return out


# ---------------------------------------------------------------- financials


async def financials(db: AsyncSession, ws: uuid.UUID) -> list[dict[str, Any]]:
    rows = await _run(
        """
        MATCH (f:Entity {workspace_id: $ws, type: 'FinancialFigure'})
        OPTIONAL MATCH (x:Entity {workspace_id: $ws})-[r]-(f) WHERE type(r) <> 'POSSIBLE_DUPLICATE'
        RETURN f {.id, .name, .description, .properties_json} AS figure,
               collect(DISTINCT CASE WHEN x IS NULL THEN NULL ELSE {id: x.id, name: x.name, type: x.type, relation: type(r)} END) AS subjects
        """,
        ws=str(ws),
    )
    mention = await entity_evidence(db, ws, {r["figure"]["id"] for r in rows})
    out = []
    for r in rows:
        f = r["figure"]
        props = _props(f)
        out.append({
            "id": f["id"],
            "name": f["name"],
            "description": f.get("description"),
            # Exactly as extracted: no conversion, aggregation or inference.
            "amount": props.get("amount"),
            "currency": props.get("currency"),
            "period": props.get("period"),
            "unit": props.get("unit"),
            "subjects": [s for s in r["subjects"] if s],
            "evidence": mention.get(f["id"]),
        })
    out.sort(key=lambda f: ((f["evidence"] or {}).get("filename") or "", f["name"]))
    return out
