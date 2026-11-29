import { motion } from "framer-motion";
import type { RetrievalMode } from "@/lib/api";
import { cn } from "@/lib/cn";

export type MetricKey =
  | "precision_at_k"
  | "recall_at_k"
  | "mrr"
  | "faithfulness"
  | "answer_relevance"
  | "correctness"
  | "context_relevance"
  | "citation_coverage";

export const METRICS: { key: MetricKey; label: string; group: "Retrieval" | "Answer quality"; help: string }[] = [
  { key: "precision_at_k", label: "Precision@K", group: "Retrieval", help: "Share of the top-K retrieved documents that are relevant." },
  { key: "recall_at_k", label: "Recall@K", group: "Retrieval", help: "Share of the relevant documents found in the top K." },
  { key: "mrr", label: "MRR", group: "Retrieval", help: "1 / rank of the first relevant document (higher = found sooner)." },
  { key: "context_relevance", label: "Context relevance", group: "Retrieval", help: "Share of retrieved passages the judge found relevant to the question." },
  { key: "faithfulness", label: "Faithfulness", group: "Answer quality", help: "Share of the answer’s claims that the sources support." },
  { key: "answer_relevance", label: "Answer relevance", group: "Answer quality", help: "How directly the answer addresses the question." },
  { key: "correctness", label: "Correctness", group: "Answer quality", help: "Agreement with the expected answer." },
  { key: "citation_coverage", label: "Citation coverage", group: "Answer quality", help: "Share of answer sentences that carry a citation." },
];

export const MODE_COLOR: Record<RetrievalMode, string> = {
  standard: "#D6AD64",
  graph: "#4776D0",
  hybrid: "#FF7849",
};

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)}%`);
export const num = (v: number | null | undefined, digits = 2) => (v === null || v === undefined ? "—" : v.toFixed(digits));

export function ScoreBar({ value, color = "#202124", best }: { value: number | null | undefined; color?: string; best?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-graphite-900/[0.07]">
        {value !== null && value !== undefined && (
          <motion.div className="h-full rounded-full" style={{ backgroundColor: color }} initial={{ width: 0 }} animate={{ width: `${Math.max(2, value * 100)}%` }} transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }} />
        )}
      </div>
      <span className={cn("w-10 text-right font-mono text-[0.7rem] tabular-nums", best ? "font-semibold text-graphite-900" : "text-graphite-600")}>
        {value === null || value === undefined ? "—" : value.toFixed(2)}
      </span>
    </div>
  );
}
