import { useState } from "react";
import { Link } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  FileText,
  ListTree,
  Loader2,
  Network,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { AtlasMark } from "@/components/layout/AtlasLogo";
import { EntitySwatch } from "@/components/graph/EntityBadge";
import { relationLabel } from "@/components/graph/entityStyles";
import { MenuItem, Popover } from "@/components/ui/Popover";
import type { AnswerSource, ChatMessage, RetrievalMode } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDuration, formatNumber } from "@/lib/format";
import { ease } from "@/lib/motion";
import { AnswerMarkdown } from "./AnswerMarkdown";
import { MODES, modeLabel } from "./modes";

export function sourceHref(s: AnswerSource) {
  const params = new URLSearchParams({ doc: s.document_id, chunk: s.chunk_id, ci: String(s.chunk_index) });
  if (s.page_number) params.set("page", String(s.page_number));
  return `/documents?${params}`;
}

export function UserBubble({ message }: { message: ChatMessage }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-graphite-900 px-4 py-2.5 text-[0.94rem] leading-relaxed text-sand-100">
        {message.content}
      </div>
    </motion.div>
  );
}

export function AssistantMessage({
  message,
  streaming,
  onCite,
  onRegenerate,
  onFeedback,
  onFollowUp,
  isLast,
}: {
  message: ChatMessage;
  streaming: boolean;
  onCite: (s: AnswerSource) => void;
  onRegenerate: (mode?: RetrievalMode) => void;
  onFeedback: (rating: 1 | -1) => void;
  onFollowUp: (q: string) => void;
  isLast: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const retrieving = streaming && !message.content;
  const failed = message.status === "error" || message.status === "interrupted";
  const m = message.metrics;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <motion.article initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: { ease } }} className="flex gap-3">
      <div className="hidden shrink-0 pt-0.5 sm:block">
        <AtlasMark size={28} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex items-center gap-2">
          <span className="font-mono text-[0.62rem] uppercase tracking-[0.14em] text-graphite-500">{modeLabel(message.mode)}</span>
          {streaming && <Loader2 className="h-3 w-3 animate-spin text-persimmon-500" />}
        </div>

        {retrieving && <LiveSteps message={message} />}

        {message.content && (
          <AnswerMarkdown content={message.content} sources={message.sources} onCite={onCite} streaming={streaming} />
        )}

        {failed && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="flex-1">
              {message.error ?? "The answer could not be completed."}
              <button onClick={() => onRegenerate()} className="ml-2 font-medium underline underline-offset-2">
                Try again
              </button>
            </div>
          </div>
        )}

        {!streaming && message.status === "complete" && (
          <>
            <Evidence message={message} onCite={onCite} />

            <div className="mt-3 flex flex-wrap items-center gap-x-1 gap-y-2 text-graphite-500">
              <IconButton label={copied ? "Copied" : "Copy answer"} onClick={copy}>
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              </IconButton>
              <Popover
                trigger={({ toggle }) => (
                  <IconButton label="Regenerate" onClick={toggle}>
                    <RotateCcw className="h-3.5 w-3.5" />
                  </IconButton>
                )}
                panelClassName="w-56"
              >
                {(close) => (
                  <>
                    <p className="eyebrow px-2.5 pb-1 pt-1.5 text-[0.6rem]">Regenerate with</p>
                    {MODES.map((mode) => (
                      <MenuItem key={mode.value} icon={<mode.icon className="h-4 w-4" />} active={mode.value === message.mode} onClick={() => { close(); onRegenerate(mode.value); }}>
                        {mode.label}
                      </MenuItem>
                    ))}
                  </>
                )}
              </Popover>
              <IconButton label="Helpful" active={message.feedback === 1} onClick={() => onFeedback(1)}>
                <ThumbsUp className="h-3.5 w-3.5" />
              </IconButton>
              <IconButton label="Not helpful" active={message.feedback === -1} onClick={() => onFeedback(-1)}>
                <ThumbsDown className="h-3.5 w-3.5" />
              </IconButton>
              <span className="ml-2 font-mono text-[0.62rem] uppercase tracking-wider text-graphite-400">
                {formatDuration(m.latency_ms)}
                {m.first_token_ms ? ` · first token ${formatDuration(m.first_token_ms)}` : ""}
                {m.input_tokens ? ` · ${formatNumber((m.input_tokens ?? 0) + (m.output_tokens ?? 0))} tokens` : ""}
                {m.cost_usd != null ? ` · $${m.cost_usd.toFixed(4)}` : ""}
              </span>
            </div>

            {isLast && message.followups.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {message.followups.map((q) => (
                  <button
                    key={q}
                    onClick={() => onFollowUp(q)}
                    className="group flex items-center gap-1.5 rounded-full bg-white/70 px-3 py-1.5 text-left text-xs text-graphite-700 ring-1 ring-graphite-900/10 transition-all hover:bg-white hover:text-graphite-900 hover:shadow-card"
                  >
                    {q}
                    <ArrowRight className="h-3 w-3 text-graphite-400 transition-transform group-hover:translate-x-0.5 group-hover:text-persimmon-600" />
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </motion.article>
  );
}

function IconButton({ label, onClick, children, active }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean }) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-graphite-900/5 hover:text-graphite-900",
        active && "bg-persimmon-100 text-persimmon-600 hover:bg-persimmon-100",
      )}
    >
      {children}
    </button>
  );
}

function LiveSteps({ message }: { message: ChatMessage }) {
  const steps = message.steps;
  return (
    <div className="rounded-xl bg-white/60 p-3 ring-1 ring-graphite-900/[0.06]">
      {steps.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-graphite-600">
          <span className="h-1.5 w-1.5 animate-ping rounded-full bg-persimmon-500" />
          {message.mode === "standard" ? "Searching passages…" : "Analysing the question and searching the graph…"}
        </p>
      ) : (
        <ul className="space-y-1">
          {steps.map((s) => (
            <motion.li key={s.name} initial={{ opacity: 0, x: -4 }} animate={{ opacity: 1, x: 0 }} className="flex items-center gap-2 text-xs text-graphite-600">
              <Check className="h-3 w-3 text-emerald-600" />
              <span className="font-medium text-graphite-800">{s.label}</span>
              <span className="truncate text-graphite-500">{s.detail}</span>
            </motion.li>
          ))}
          <li className="flex items-center gap-2 pt-1 text-xs text-graphite-600">
            <Loader2 className="h-3 w-3 animate-spin text-persimmon-500" /> Writing the answer…
          </li>
        </ul>
      )}
    </div>
  );
}

type Tab = "sources" | "graph" | "trace";

function Evidence({ message, onCite }: { message: ChatMessage; onCite: (s: AnswerSource) => void }) {
  const [open, setOpen] = useState(false);
  const facts = message.graph.facts ?? [];
  const paths = message.graph.paths ?? [];
  const hasGraph = facts.length > 0;
  const [tab, setTab] = useState<Tab>("sources");
  const cited = message.sources.filter((s) => s.cited).length;
  if (!message.sources.length && !hasGraph) return null;

  const tabs: { id: Tab; label: string; icon: typeof FileText; count?: number }[] = [
    { id: "sources", label: "Sources", icon: FileText, count: message.sources.length },
    ...(hasGraph ? [{ id: "graph" as Tab, label: "Graph evidence", icon: Network, count: facts.length }] : []),
    { id: "trace", label: "Retrieval steps", icon: ListTree, count: message.steps.length },
  ];

  return (
    <div className="mt-4 overflow-hidden rounded-xl bg-white/60 ring-1 ring-graphite-900/[0.07]">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left">
        <span className="flex -space-x-1">
          {message.sources.slice(0, 4).map((s) => (
            <span key={s.index} className="flex h-5 w-5 items-center justify-center rounded-full bg-sand-100 font-mono text-[0.55rem] font-semibold text-graphite-600 ring-2 ring-white">
              {s.index}
            </span>
          ))}
        </span>
        <span className="flex-1 text-xs text-graphite-600">
          <span className="font-medium text-graphite-800">
            {cited} of {message.sources.length} sources cited
          </span>
          {hasGraph && ` · ${facts.length} graph facts`}
          {(message.graph.entities?.length ?? 0) > 0 && ` · ${message.graph.entities!.length} entities`}
        </span>
        <ChevronDown className={cn("h-4 w-4 text-graphite-400 transition-transform", open && "rotate-180")} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0 }} animate={{ height: "auto" }} exit={{ height: 0 }} transition={{ duration: 0.25, ease }} className="overflow-hidden">
            <div className="border-t hairline">
              <nav className="flex gap-1 px-2 pt-2">
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setTab(t.id)}
                    className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors", tab === t.id ? "bg-graphite-900 text-sand-100" : "text-graphite-600 hover:bg-graphite-900/5")}
                  >
                    <t.icon className="h-3.5 w-3.5" /> {t.label}
                    <span className="font-mono text-[0.6rem] opacity-70">{t.count}</span>
                  </button>
                ))}
              </nav>
              <div className="scrollbar-thin max-h-[420px] overflow-y-auto p-3">
                {tab === "sources" && (
                  <ul className="space-y-2">
                    {message.sources.map((s) => (
                      <li key={s.index}>
                        <button onClick={() => onCite(s)} className={cn("w-full rounded-lg p-2.5 text-left transition-colors hover:bg-white", s.cited ? "bg-white/80 ring-1 ring-persimmon-300/60" : "bg-white/40")}>
                          <div className="flex items-center gap-2 text-xs">
                            <span className={cn("flex h-5 min-w-5 items-center justify-center rounded font-mono text-[0.6rem] font-semibold", s.cited ? "bg-persimmon-100 text-persimmon-600" : "bg-graphite-900/5 text-graphite-500")}>{s.index}</span>
                            <span className="min-w-0 flex-1 truncate font-medium text-graphite-800">{s.filename}</span>
                            {s.page_number && <span className="text-graphite-500">p.{s.page_number}</span>}
                            {s.origins.map((o) => (
                              <span key={o} className={cn("rounded px-1.5 font-mono text-[0.55rem] uppercase", o === "graph" ? "bg-cobalt-100 text-cobalt-700" : "bg-gold-100 text-gold-700")}>{o}</span>
                            ))}
                          </div>
                          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-graphite-600">{s.excerpt}</p>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {tab === "graph" && (
                  <div className="space-y-4">
                    {paths.length > 0 && (
                      <div>
                        <p className="eyebrow mb-2">How it connects</p>
                        <ul className="space-y-2">
                          {paths.map((path, i) => (
                            <li key={i} className="flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-lg bg-cobalt-100/50 px-2.5 py-2 text-xs">
                              {path.map((step, j) =>
                                step.name ? (
                                  <span key={j} className="inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 font-medium text-graphite-800 shadow-card">
                                    <EntitySwatch type={step.type} size={8} />
                                    {step.name}
                                  </span>
                                ) : (
                                  <span key={j} className="font-mono text-[0.6rem] uppercase tracking-wide text-cobalt-700">
                                    {step.forward === false ? "←" : ""}
                                    {relationLabel(step.type)}
                                    {step.forward === false ? "" : "→"}
                                  </span>
                                ),
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div>
                      <p className="eyebrow mb-2">Facts used</p>
                      <ul className="space-y-1.5">
                        {facts.map((f) => {
                          const src = f.source_index ? message.sources[f.source_index - 1] : undefined;
                          return (
                            <li key={f.relationship_id} className="rounded-lg bg-white/70 p-2 text-xs">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-graphite-900">{f.source.name}</span>
                                <span className="font-mono text-[0.6rem] uppercase text-graphite-500">{relationLabel(f.type)} →</span>
                                <span className="font-medium text-graphite-900">{f.target.name}</span>
                                <span className="ml-auto font-mono text-[0.55rem] text-graphite-400">hop {f.hop}</span>
                                {src && (
                                  <button onClick={() => onCite(src)} className="rounded bg-persimmon-100 px-1 font-mono text-[0.6rem] font-semibold text-persimmon-600 hover:bg-persimmon-500 hover:text-white">
                                    {src.index}
                                  </button>
                                )}
                              </div>
                              {f.evidence && <p className="mt-1 text-graphite-500">“{f.evidence}”</p>}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  </div>
                )}
                {tab === "trace" && (
                  <ol className="space-y-1.5">
                    {message.steps.map((s, i) => (
                      <li key={s.name} className="flex gap-2.5 text-xs">
                        <span className="w-4 shrink-0 text-right font-mono text-graphite-400">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <span className="font-medium text-graphite-800">{s.label}</span>
                          <p className="text-graphite-500">{s.detail}</p>
                        </div>
                        <span className="shrink-0 font-mono text-[0.65rem] tabular-nums text-graphite-400">{formatDuration(s.ms)}</span>
                      </li>
                    ))}
                    <li className="flex gap-2.5 border-t hairline pt-1.5 text-xs">
                      <span className="w-4 shrink-0" />
                      <span className="flex-1 font-medium text-graphite-800">Answer generation</span>
                      <span className="font-mono text-[0.65rem] text-graphite-400">{formatDuration(message.metrics.generation_ms)}</span>
                    </li>
                  </ol>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function SourceLink({ source }: { source: AnswerSource }) {
  return (
    <Link to={sourceHref(source)} className="font-medium text-cobalt-700 hover:text-cobalt-500">
      Open in document
    </Link>
  );
}
