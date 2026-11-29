"""Read queries over the workspace knowledge graph.

Every query is anchored on `workspace_id`, and traversals check it on every
relationship, so results can never include another tenant's data.
POSSIBLE_DUPLICATE links are review hints, not facts, and are excluded from
traversal.
"""

import json
import uuid
from dataclasses import dataclass, field
from typing import Any

from app.db.neo4j import get_neo4j_driver
from app.graph.schema import EntityType, RelationType

FACT_FILTER = "type(r) <> 'POSSIBLE_DUPLICATE'"


@dataclass
class GraphData:
    nodes: list[dict[str, Any]] = field(default_factory=list)
    edges: list[dict[str, Any]] = field(default_factory=list)
    truncated: bool = False
    # Entities with no relationships, left out of the overview (still searchable).
    unconnected: int = 0


def _node(n) -> dict[str, Any]:
    return {
        "id": n["id"],
        "name": n["name"],
        "type": n["type"],
        "description": n.get("description"),
        "confidence": n.get("confidence"),
        "mention_count": n.get("mention_count", 0),
        "document_count": len(n.get("document_ids") or []),
        "aliases": n.get("aliases") or [],
    }


def _edge(r, source_id: str, target_id: str) -> dict[str, Any]:
    return {
        "id": r["id"],
        "source": source_id,
        "target": target_id,
        "type": r.type,
        "description": r.get("description"),
        "confidence": r.get("confidence"),
        "evidence_count": r.get("evidence_count", 0),
        "document_count": len(r.get("document_ids") or []),
    }


def _clean_types(types: list[str] | None, enum) -> list[str] | None:
    if not types:
        return None
    valid = {t.value for t in enum}
    return [t for t in types if t in valid] or None


async def _run(query: str, **params):
    async with get_neo4j_driver().session() as session:
        result = await session.run(query, **params)
        return [record async for record in result]


async def graph_stats(ws: uuid.UUID) -> dict[str, Any]:
    by_type = await _run(
        "MATCH (e:Entity {workspace_id: $ws}) RETURN e.type AS type, count(*) AS n ORDER BY n DESC", ws=str(ws)
    )
    by_rel = await _run(
        f"MATCH (:Entity {{workspace_id: $ws}})-[r]->(:Entity) WHERE {FACT_FILTER} "
        "RETURN type(r) AS type, count(*) AS n ORDER BY n DESC",
        ws=str(ws),
    )
    dups = await _run(
        "MATCH (:Entity {workspace_id: $ws})-[d:POSSIBLE_DUPLICATE]->(:Entity) RETURN count(d) AS n", ws=str(ws)
    )
    return {
        "entities": sum(r["n"] for r in by_type),
        "relationships": sum(r["n"] for r in by_rel),
        "possible_duplicates": dups[0]["n"] if dups else 0,
        "entity_types": {r["type"]: r["n"] for r in by_type},
        "relationship_types": {r["type"]: r["n"] for r in by_rel},
    }


async def overview(
    ws: uuid.UUID, limit: int, types: list[str] | None, rel_types: list[str] | None, min_confidence: float
) -> GraphData:
    """The most connected entities and the relationships among them, a
    bounded starting view instead of the whole graph."""
    types = _clean_types(types, EntityType)
    rel_types = _clean_types(rel_types, RelationType)
    nodes = await _run(
        f"""
        MATCH (e:Entity {{workspace_id: $ws}})
        WHERE ($types IS NULL OR e.type IN $types) AND coalesce(e.confidence, 0) >= $min_conf
        OPTIONAL MATCH (e)-[r]-(:Entity {{workspace_id: $ws}}) WHERE {FACT_FILTER}
          AND ($rel_types IS NULL OR type(r) IN $rel_types)
        WITH e, count(r) AS degree
        ORDER BY degree DESC, e.mention_count DESC, e.name
        WITH collect({{e: e, degree: degree}}) AS ranked
        WITH ranked, [x IN ranked WHERE x.degree > 0] AS connected
        RETURN size(connected) AS total, size(ranked) - size(connected) AS unconnected,
               CASE WHEN size(connected) > 0 THEN connected[0..$limit] ELSE ranked[0..$limit] END AS top
        """,
        ws=str(ws), types=types, rel_types=rel_types, min_conf=min_confidence, limit=limit,
    )
    if not nodes:
        return GraphData()
    total = nodes[0]["total"]
    top = nodes[0]["top"]
    unconnected = nodes[0]["unconnected"] if total else 0
    ids = [item["e"]["id"] for item in top]
    edges = await _run(
        f"""
        MATCH (a:Entity {{workspace_id: $ws}})-[r]->(b:Entity {{workspace_id: $ws}})
        WHERE a.id IN $ids AND b.id IN $ids AND {FACT_FILTER}
          AND ($rel_types IS NULL OR type(r) IN $rel_types) AND coalesce(r.confidence, 0) >= $min_conf
        RETURN r, a.id AS s, b.id AS t
        """,
        ws=str(ws), ids=ids, rel_types=rel_types, min_conf=min_confidence,
    )
    data = GraphData(
        nodes=[{**_node(item["e"]), "degree": item["degree"]} for item in top],
        edges=[_edge(rec["r"], rec["s"], rec["t"]) for rec in edges],
        truncated=total > len(top),
        unconnected=unconnected,
    )
    return data


async def search_entities(ws: uuid.UUID, q: str, types: list[str] | None, limit: int) -> list[dict[str, Any]]:
    types = _clean_types(types, EntityType)
    records = await _run(
        """
        MATCH (e:Entity {workspace_id: $ws})
        WHERE ($types IS NULL OR e.type IN $types)
          AND (toLower(e.name) CONTAINS $q OR any(a IN coalesce(e.aliases, []) WHERE toLower(a) CONTAINS $q))
        WITH e, CASE WHEN toLower(e.name) STARTS WITH $q THEN 0 ELSE 1 END AS rank
        RETURN e ORDER BY rank, e.mention_count DESC, e.name LIMIT $limit
        """,
        ws=str(ws), q=q.lower().strip(), types=types, limit=limit,
    )
    return [_node(r["e"]) for r in records]


async def get_entity(ws: uuid.UUID, entity_id: uuid.UUID) -> dict[str, Any] | None:
    records = await _run(
        f"""
        MATCH (e:Entity {{id: $id, workspace_id: $ws}})
        OPTIONAL MATCH (e)-[out]->(t:Entity {{workspace_id: $ws}}) WHERE type(out) <> 'POSSIBLE_DUPLICATE'
        WITH e, collect(CASE WHEN out IS NULL THEN NULL ELSE {{r: out, other: t}} END) AS outgoing
        OPTIONAL MATCH (s:Entity {{workspace_id: $ws}})-[inc]->(e) WHERE type(inc) <> 'POSSIBLE_DUPLICATE'
        WITH e, outgoing, collect(CASE WHEN inc IS NULL THEN NULL ELSE {{r: inc, other: s}} END) AS incoming
        OPTIONAL MATCH (e)-[d:POSSIBLE_DUPLICATE]-(dup:Entity {{workspace_id: $ws}})
        RETURN e, outgoing, incoming, collect(CASE WHEN dup IS NULL THEN NULL ELSE {{other: dup, score: d.score}} END) AS dups
        """,
        id=str(entity_id), ws=str(ws),
    )
    if not records:
        return None
    rec = records[0]
    e = rec["e"]

    def rel_view(item, direction: str) -> dict[str, Any]:
        r, other = item["r"], item["other"]
        return {
            **_edge(r, e["id"] if direction == "out" else other["id"], other["id"] if direction == "out" else e["id"]),
            "direction": direction,
            "other": {"id": other["id"], "name": other["name"], "type": other["type"]},
        }

    return {
        **_node(e),
        "properties": json.loads(e.get("properties_json") or "{}"),
        "document_ids": e.get("document_ids") or [],
        "outgoing": [rel_view(i, "out") for i in rec["outgoing"]],
        "incoming": [rel_view(i, "in") for i in rec["incoming"]],
        "possible_duplicates": [
            {"id": d["other"]["id"], "name": d["other"]["name"], "type": d["other"]["type"], "score": d["score"]}
            for d in rec["dups"]
        ],
    }


async def neighborhood(
    ws: uuid.UUID, entity_id: uuid.UUID, depth: int, limit: int, rel_types: list[str] | None
) -> GraphData:
    depth = max(1, min(depth, 3))
    rel_types = _clean_types(rel_types, RelationType)
    records = await _run(
        f"""
        MATCH (c:Entity {{id: $id, workspace_id: $ws}})
        OPTIONAL MATCH p = (c)-[*1..{depth}]-(n:Entity {{workspace_id: $ws}})
        WHERE all(r IN relationships(p) WHERE r.workspace_id = $ws AND {FACT_FILTER}
                  AND ($rel_types IS NULL OR type(r) IN $rel_types))
        WITH c, n, min(length(p)) AS hops
        ORDER BY hops, n.mention_count DESC
        WITH c, collect(n)[0..$limit] AS ns, count(n) AS total
        RETURN c, ns, total
        """,
        id=str(entity_id), ws=str(ws), limit=limit, rel_types=rel_types,
    )
    if not records:
        return GraphData()
    rec = records[0]
    nodes = [rec["c"], *[n for n in rec["ns"] if n is not None]]
    ids = [n["id"] for n in nodes]
    edges = await _run(
        f"""
        MATCH (a:Entity {{workspace_id: $ws}})-[r]->(b:Entity {{workspace_id: $ws}})
        WHERE a.id IN $ids AND b.id IN $ids AND {FACT_FILTER}
          AND ($rel_types IS NULL OR type(r) IN $rel_types)
        RETURN r, a.id AS s, b.id AS t
        """,
        ws=str(ws), ids=ids, rel_types=rel_types,
    )
    return GraphData(
        nodes=[_node(n) for n in nodes],
        edges=[_edge(e["r"], e["s"], e["t"]) for e in edges],
        truncated=rec["total"] > len(nodes) - 1,
    )


async def find_paths(
    ws: uuid.UUID, source_id: uuid.UUID, target_id: uuid.UUID, max_depth: int, limit: int
) -> list[dict[str, Any]]:
    """The k shortest connecting paths (undirected), shortest first.

    Returning several paths, not just the single shortest, matters: a hub
    entity (e.g. the company that is party to every contract) often creates a
    short but uninformative route, while the meaningful dependency chain is a
    hop or two longer. Paths visiting the same entities via different
    relationship wording are collapsed into one.
    """
    max_depth = max(1, min(max_depth, 6))
    records = await _run(
        f"""
        MATCH (a:Entity {{id: $a, workspace_id: $ws}}), (b:Entity {{id: $b, workspace_id: $ws}})
        MATCH p = SHORTEST {limit * 4} (a) ((x)-[r WHERE r.workspace_id = $ws AND {FACT_FILTER}]-(y)){{1,{max_depth}}} (b)
        RETURN p
        """,
        a=str(source_id), b=str(target_id), ws=str(ws),
    )
    paths = []
    seen: set[tuple[str, ...]] = set()
    for rec in records:
        p = rec["p"]
        key = tuple(n["id"] for n in p.nodes)
        if key in seen:
            continue
        seen.add(key)
        if len(paths) >= limit:
            break
        paths.append(
            {
                "length": len(p.relationships),
                "nodes": [_node(n) for n in p.nodes],
                "edges": [_edge(r, r.start_node["id"], r.end_node["id"]) for r in p.relationships],
            }
        )
    return paths


async def get_relationship(ws: uuid.UUID, rel_id: uuid.UUID) -> dict[str, Any] | None:
    records = await _run(
        f"""
        MATCH (a:Entity {{workspace_id: $ws}})-[r {{id: $id}}]->(b:Entity {{workspace_id: $ws}})
        WHERE {FACT_FILTER}
        RETURN r, a, b LIMIT 1
        """,
        ws=str(ws), id=str(rel_id),
    )
    if not records:
        return None
    rec = records[0]
    return {
        **_edge(rec["r"], rec["a"]["id"], rec["b"]["id"]),
        "source_entity": {"id": rec["a"]["id"], "name": rec["a"]["name"], "type": rec["a"]["type"]},
        "target_entity": {"id": rec["b"]["id"], "name": rec["b"]["name"], "type": rec["b"]["type"]},
    }
