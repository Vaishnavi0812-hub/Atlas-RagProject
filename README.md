# ATLAS — Enterprise Knowledge Intelligence Platform

> Turn disconnected information into connected intelligence.

ATLAS turns business documents such as contracts, financial reports and policies into a **knowledge graph**. It then answers questions that span several documents by combining **vector search** with **graph traversal (GraphRAG)**. Every answer is backed by citations and the relationships used to reach it.

*Example:* "Which projects are at risk if Vendor Alpha fails to deliver, and do any have contracts expiring soon?" The answer connects facts from four separate documents.

> 🚧 In active development. Core platform, comparison lab, evaluation framework and domain insights are complete; the analytics dashboard and final hardening are being built now.

## Highlights

- **Multi-tenant SaaS architecture:** organizations, workspaces and role-based access (Owner / Admin / Editor / Viewer), enforced on the backend across PostgreSQL, Neo4j and Qdrant
- **Secure authentication:** bcrypt, JWT in httpOnly cookies, token revocation, rate limiting and email-bound invitation links
- **Asynchronous ingestion pipeline:** PDF, DOCX, TXT and Markdown are validated, extracted, cleaned, chunked with source offsets and embedded into Qdrant by a background worker, with live progress, retries and clean deletion
- **Knowledge graph construction:** an LLM extracts typed entities and relationships with structured output; every fact must quote verbatim evidence or it is discarded; entities are resolved across documents ("Vendor Alpha" = "Vendor Alpha Components Ltd.") and stored in Neo4j with full provenance
- **Interactive graph explorer:** Cytoscape.js view with search, type filters, neighbourhood expansion, multi-hop path finding and the source passage behind every node and edge
- **Three retrieval engines:** Standard RAG (vector search), GraphRAG (entity linking plus relevance-guided multi-hop traversal) and Hybrid (weighted rank fusion of both). Each mode is measured rather than assumed better: on the small bundled corpus all three score closely, with Hybrid leading on answer relevance and citation coverage
- **RAG vs GraphRAG Comparison Lab:** runs one question through all three engines concurrently and reports answers, evidence, latency, tokens, cost and judged quality side by side
- **Evaluation framework:** datasets with expected answers and source documents; background runs measure Precision@K, Recall@K and MRR exactly, plus faithfulness, relevance, correctness and citation coverage via an itemised LLM judge; human ratings alongside
- **Domain intelligence:** vendor dependency chains with single-source detection, contract expiry tracking, compliance coverage and financial figures, all read from the same knowledge graph with evidence
- **Evidence-backed chat:** streaming answers with clickable citations that open the source passage or PDF page, reasoning paths, a retrieval trace, follow-up rewriting, suggested questions and feedback
- **Polished product UI:** custom design system, animated interactions, responsive layout
- **Tested:** integration tests cover authentication, permissions, ingestion and tenant isolation

## Tech stack

**Frontend:** React · TypeScript · Vite · Tailwind CSS · Framer Motion · React Query
**Backend:** Python · FastAPI · SQLAlchemy · Alembic · Pydantic
**Data:** PostgreSQL · Neo4j (graph) · Qdrant (vectors) · Redis
**AI:** Gemini (swappable provider layer) · **Infra:** Docker Compose

## Run locally

Requires Docker and Node.js 20+.

```bash
cp .env.example .env            # set JWT_SECRET (and GEMINI_API_KEY)
docker compose up -d --build    # databases, API and background worker
cd frontend && npm install && npm run dev
```

Open http://localhost:5180. API docs are at http://localhost:8010/docs. A fictional sample corpus to upload is in [`sample_data/`](sample_data/).

Run the tests with `docker compose exec backend pytest`.
