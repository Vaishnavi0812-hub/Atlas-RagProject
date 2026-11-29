import { Layers, Network, Search, type LucideIcon } from "lucide-react";
import type { RetrievalMode } from "@/lib/api";

export const MODES: { value: RetrievalMode; label: string; short: string; icon: LucideIcon; description: string }[] = [
  {
    value: "standard",
    label: "Standard RAG",
    short: "RAG",
    icon: Search,
    description: "Semantic search over document passages. Fast baseline; may miss facts that aren’t worded like the question.",
  },
  {
    value: "graph",
    label: "GraphRAG",
    short: "Graph",
    icon: Network,
    description: "Links entities in your question to the knowledge graph and follows relationships across documents.",
  },
  {
    value: "hybrid",
    label: "Hybrid GraphRAG",
    short: "Hybrid",
    icon: Layers,
    description: "Combines semantic search and graph traversal, fusing both sets of evidence.",
  },
];

export const modeLabel = (mode: RetrievalMode | null | undefined) => MODES.find((m) => m.value === mode)?.label ?? "Hybrid GraphRAG";
