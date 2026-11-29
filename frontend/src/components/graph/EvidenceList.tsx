import { Link } from "react-router-dom";
import { ArrowUpRight, Quote } from "lucide-react";
import type { Evidence } from "@/lib/api";

/** Verbatim supporting passages, each linking to its source document. */
export function EvidenceList({ items, empty = "No supporting text recorded." }: { items: Evidence[]; empty?: string }) {
  if (!items.length) return <p className="text-xs text-graphite-500">{empty}</p>;
  return (
    <ul className="space-y-2.5">
      {items.map((e) => (
        <li key={e.id} className="rounded-xl bg-white/80 p-3 ring-1 ring-graphite-900/[0.06]">
          <div className="flex gap-2">
            <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-500" />
            <p className="text-[0.8rem] leading-relaxed text-graphite-800">{e.evidence}</p>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2 pl-5">
            <Link
              to={`/documents?doc=${e.document_id}`}
              className="group inline-flex min-w-0 items-center gap-1 text-xs font-medium text-cobalt-700 hover:text-cobalt-500"
            >
              <span className="truncate">{e.filename}</span>
              {e.page_number !== null && <span className="shrink-0 text-graphite-500">· p.{e.page_number}</span>}
              <ArrowUpRight className="h-3 w-3 shrink-0 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
            </Link>
            <span className="shrink-0 font-mono text-[0.6rem] uppercase tracking-wider text-graphite-400">
              conf {Math.round(e.confidence * 100)}%
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}
