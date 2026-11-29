"""Knowledge-graph retrieval: relevance-guided multi-hop traversal.

Starting from the entities linked in the question, the graph is explored
breadth-first as a *beam search*: at each hop only the most promising nodes
are expanded. A node's score multiplies along the path:

    parent score × edge confidence × relation boost × target-type boost
                 × hop decay × hub penalty

  * relation boost: the edge's type is one the question needs (e.g. SUPPLIES)
  * target-type boost: the node is a type the question asks about (Project)
  * hop decay: shorter chains are preferred
  * hub penalty: highly connected nodes (the company party to every
    contract) are informative only rarely, so they are dampened

This bounds work by depth × beam width regardless of graph size, and the
highest-scoring edges become the "facts" given to the answer model, each with
its best verbatim evidence passage.
"""

import math
import time
import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.neo4j import get_neo4j_driver
from app.graph.queries import find_paths
from app.models import RelationshipEvidence
from app.rag.analysis import QueryAnalysis
from app.rag.types import EntityHit, Fact, Passage, Step
from app.rag.vector import load_passages

HOP_DECAY = 0.85
RELATION_BOOST = 1.5
TARGET_BOOST = 1.4
WEAK_RELATION = {"ASSOCIATED_WITH": 0.8}
BEAM_WIDTH = 12


@dataclass
class _Node:
    hit: EntityHit
    score: float
    hop: int
    parent: str | None
    via: str | None  # relationship id from parent


async def _neighbours(ws: uuid.UUID, node_ids: list[str]) -> list[dict]:
    async with get_neo4j_driver().session() as session:
        result = await session.run(
            """
            UNWIND $ids AS nid
            MATCH (a:Entity {id: nid, workspace_id: $ws})-[r]-(b:Entity {workspace_id: $ws})
            WHERE type(r) <> 'POSSIBLE_DUPLICATE' AND r.workspace_id = $ws
            RETURN nid AS from_id, r.id AS rel_id, type(r) AS rel_type, coalesce(r.confidence, 0.7) AS conf,
                   startNode(r).id AS source_id, r.description AS description,
                   b.id AS id, b.name AS name, b.type AS type, COUNT { (b)--() } AS degree
            """,
            ids=node_ids,
            ws=str(ws),
        )
        return [dict(r) async for r in result]


def _hub_penalty(degree: int) -> float:
    return 1.0 / (1.0 + math.log1p(max(degree - 4, 0) / 4))


async def traverse(
    ws: uuid.UUID,
    seeds: list[EntityHit],
    analysis: QueryAnalysis,
    depth: int,
    max_facts: int,
) -> tuple[list[Fact], dict[str, _Node], list[Step]]:
    started = time.perf_counter()
    wanted_relations = {r.value for r in analysis.relation_types}
    wanted_types = {t.value for t in analysis.target_types}

    nodes: dict[str, _Node] = {s.id: _Node(s, 1.0, 0, None, None) for s in seeds}
    edges: dict[str, Fact] = {}
    frontier = [s.id for s in seeds]
    explored = 0

    for hop in range(1, depth + 1):
        if not frontier:
            break
        rows = await _neighbours(ws, frontier)
        explored += len(rows)
        candidates: dict[str, _Node] = {}
        for row in rows:
            parent = nodes[row["from_id"]]
            boost = RELATION_BOOST if row["rel_type"] in wanted_relations else WEAK_RELATION.get(row["rel_type"], 1.0)
            type_boost = TARGET_BOOST if row["type"] in wanted_types else 1.0
            score = parent.score * row["conf"] * boost * type_boost * HOP_DECAY * _hub_penalty(row["degree"])
            hit = EntityHit(id=row["id"], name=row["name"], type=row["type"])
            parent_hit = parent.hit
            forward = row["source_id"] == parent_hit.id
            fact = Fact(
                relationship_id=row["rel_id"],
                source=parent_hit if forward else hit,
                type=row["rel_type"],
                target=hit if forward else parent_hit,
                description=row["description"],
                confidence=row["conf"],
                score=score,
                hop=hop,
            )
            if row["rel_id"] not in edges or edges[row["rel_id"]].score < score:
                edges[row["rel_id"]] = fact
            if row["id"] in nodes:
                continue  # already reached by a shorter path
            best = candidates.get(row["id"])
            if best is None or score > best.score:
                candidates[row["id"]] = _Node(hit, score, hop, parent_hit.id, row["rel_id"])
        beam = sorted(candidates.values(), key=lambda n: n.score, reverse=True)[:BEAM_WIDTH]
        for node in beam:
            nodes[node.hit.id] = node
        frontier = [n.hit.id for n in beam]

    # Keep edges that touch the retained node set, best first.
    kept = [f for f in edges.values() if f.source.id in nodes and f.target.id in nodes]
    facts = sorted(kept, key=lambda f: f.score, reverse=True)[:max_facts]
    step = Step(
        "traverse",
        "Graph traversal",
        f"depth ≤ {depth} · {explored} edges examined · {len(nodes)} entities reached · {len(facts)} facts kept",
        round((time.perf_counter() - started) * 1000),
    )
    return facts, nodes, [step]


def reasoning_paths(
    nodes: dict[str, _Node],
    facts: list[Fact],
    analysis: QueryAnalysis,
    primary: set[str] | None = None,
    limit: int = 4,
) -> list[list[dict]]:
    """Chains from a seed to the best-scoring reached entities, for display as
    'how this was connected'. Prefers chains that start at an entity named in
    the question and end at a type the question asks about."""
    fact_by_rel = {f.relationship_id: f for f in facts}
    wanted = {t.value for t in analysis.target_types}
    primary = primary or set()

    def root(n: _Node) -> str:
        while n.parent is not None and n.parent in nodes:
            n = nodes[n.parent]
        return n.hit.id

    ends = [n for n in nodes.values() if n.hop > 0 and n.via in fact_by_rel]
    ends.sort(key=lambda n: (root(n) in primary, n.hit.type in wanted, n.hop, n.score), reverse=True)
    paths, seen = [], set()
    for end in ends:
        chain, node = [], end
        while node and node.parent is not None and node.via in fact_by_rel:
            f = fact_by_rel[node.via]
            chain.append({"from": node.parent, "fact": f})
            node = nodes.get(node.parent)
        if not chain or node is None or node.parent is not None:
            continue
        chain.reverse()
        key = tuple(step["fact"].relationship_id for step in chain)
        if any(set(key) <= s for s in seen):
            continue
        seen.add(frozenset(key))
        path = [{"id": node.hit.id, "name": node.hit.name, "type": node.hit.type}]
        for step in chain:
            f = step["fact"]
            nxt = f.target if f.source.id == path[-1]["id"] else f.source
            path.append({"relationship_id": f.relationship_id, "type": f.type, "forward": f.source.id == path[-1]["id"]})
            path.append({"id": nxt.id, "name": nxt.name, "type": nxt.type})
        paths.append(path)
        if len(paths) >= limit:
            break
    return paths


async def seed_pair_facts(ws: uuid.UUID, seeds: list[EntityHit], max_depth: int) -> list[Fact]:
    """When the question names two or more entities, the connecting paths
    between them are strong evidence in their own right."""
    facts: list[Fact] = []
    for i, a in enumerate(seeds[:3]):
        for b in seeds[i + 1 : 3]:
            for path in await find_paths(ws, uuid.UUID(a.id), uuid.UUID(b.id), max_depth + 1, 2):
                names = {n["id"]: EntityHit(n["id"], n["name"], n["type"]) for n in path["nodes"]}
                for hop, e in enumerate(path["edges"], start=1):
                    facts.append(
                        Fact(
                            relationship_id=e["id"],
                            source=names[e["source"]],
                            type=e["type"],
                            target=names[e["target"]],
                            description=e["description"],
                            confidence=e["confidence"] or 0.7,
                            score=0.9 * (HOP_DECAY**hop),
                            hop=hop,
                        )
                    )
    return facts


async def attach_evidence(
    db: AsyncSession, ws: uuid.UUID, facts: list[Fact]
) -> tuple[list[Passage], Step]:
    """Best evidence passage for each fact; those passages become the graph
    mode's context, ranked by the score of the facts they support."""
    started = time.perf_counter()
    if not facts:
        return [], Step("evidence", "Evidence retrieval", "No facts to support", 0)
    ids = [uuid.UUID(f.relationship_id) for f in facts]
    rows = (
        await db.scalars(
            select(RelationshipEvidence)
            .where(RelationshipEvidence.workspace_id == ws, RelationshipEvidence.relationship_id.in_(ids))
            .order_by(RelationshipEvidence.confidence.desc())
        )
    ).all()
    best: dict[str, RelationshipEvidence] = {}
    for row in rows:
        best.setdefault(str(row.relationship_id), row)
    passages = await load_passages(db, ws, list({r.chunk_id for r in best.values()}))
    for fact in facts:
        ev = best.get(fact.relationship_id)
        if ev and ev.chunk_id in passages:
            fact.evidence = ev.evidence
            fact.evidence_chunk_id = ev.chunk_id
            p = passages[ev.chunk_id]
            p.graph_score = max(p.graph_score or 0.0, fact.score)
            p.origins.add("graph")
    ranked = sorted(passages.values(), key=lambda p: p.graph_score or 0, reverse=True)
    for p in ranked:
        p.score = p.graph_score or 0.0
    supported = sum(1 for f in facts if f.evidence)
    return ranked, Step(
        "evidence",
        "Evidence retrieval",
        f"{supported}/{len(facts)} facts backed by source passages · {len(ranked)} passages",
        round((time.perf_counter() - started) * 1000),
    )
