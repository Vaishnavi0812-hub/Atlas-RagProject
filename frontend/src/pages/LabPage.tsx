import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, ChevronDown, FileText, FlaskConical, History, Loader2, Play, Square, Target } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { TextArea } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toast";
import { AnswerMarkdown } from "@/components/chat/AnswerMarkdown";
import { sourceHref } from "@/components/chat/MessageView";
import { MODES } from "@/components/chat/modes";
import { DEFAULT_SETTINGS } from "@/components/chat/Composer";
import { METRICS, MODE_COLOR, ScoreBar } from "@/components/lab/metrics";
import { EntitySwatch } from "@/components/graph/EntityBadge";
import { relationLabel } from "@/components/graph/entityStyles";
import { useDocuments, useWorkspaceIds } from "@/hooks/useDocuments";
import { api, type ModeResult, type RetrievalMode } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDuration, formatNumber, timeAgo } from "@/lib/format";

const DEFAULT_QUESTION = "Which projects could be affected if Vendor Alpha fails to deliver, and do any have contracts expiring soon?";

export function LabPage() {
  const { orgId, wsId, workspace } = useWorkspaceIds();
  const qc = useQueryClient();
  const toast = useToast();
  const docs = useDocuments({ status: "completed" });
  const [question, setQuestion] = useState(DEFAULT_QUESTION);
  const [modes, setModes] = useState<RetrievalMode[]>(["standard", "graph", "hybrid"]);
  const [evaluate, setEvaluate] = useState(true);
  const [showTruth, setShowTruth] = useState(false);
  const [expectedAnswer, setExpectedAnswer] = useState("");
  const [expectedDocs, setExpectedDocs] = useState<string[]>([]);
  const [k, setK] = useState(3);
  const [results, setResults] = useState<Record<string, ModeResult>>({});
  const [running, setRunning] = useState<RetrievalMode[]>([]);
  const abort = useRef<AbortController | null>(null);

  const history = useQuery({
    queryKey: ["workspace", wsId ?? "none", "lab"],
    queryFn: () => api.lab.history(orgId!, wsId!),
    enabled: !!orgId && !!wsId,
  });

  const run = async () => {
    if (!orgId || !wsId || !question.trim() || !modes.length) return;
    const ordered = MODES.map((m) => m.value).filter((m) => modes.includes(m));
    setResults({});
    setRunning(ordered);
    const controller = new AbortController();
    abort.current = controller;
    await api.lab.compare(
      orgId,
      wsId,
      {
        question: question.trim(),
        modes: ordered,
        settings: DEFAULT_SETTINGS,
        evaluate,
        expected_answer: showTruth && expectedAnswer.trim() ? expectedAnswer.trim() : null,
        expected_document_ids: showTruth ? expectedDocs : [],
        k,
      },
      {
        onResult: (r) => {
          setResults((prev) => ({ ...prev, [r.mode]: r }));
          setRunning((prev) => prev.filter((m) => m !== r.mode));
        },
        onDone: () => qc.invalidateQueries({ queryKey: ["workspace", wsId, "lab"] }),
        onError: (m) => toast({ title: "Comparison failed", description: m, tone: "error" }),
      },
      controller.signal,
    );
    setRunning([]);
    abort.current = null;
  };

  const loadPast = async (id: string) => {
    if (!orgId || !wsId) return;
    const past = await api.lab.get(orgId, wsId, id);
    setQuestion(past.question);
    setExpectedAnswer(past.expected_answer ?? "");
    setExpectedDocs(past.expected_document_ids);
    setShowTruth(!!past.expected_answer || past.expected_document_ids.length > 0);
    setModes(Object.keys(past.results) as RetrievalMode[]);
    setResults(past.results);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const shown = MODES.filter((m) => modes.includes(m.value) && (results[m.value] || running.includes(m.value)));
  const busy = running.length > 0;

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow={`Intelligence · ${workspace?.name ?? "Comparison Lab"}`}
        title="RAG vs GraphRAG"
        description="Run one question through each retrieval strategy on the same documents and settings, then compare answers, evidence, latency, cost and measured quality."
      />

      <Card className="p-5 md:p-6">
        <TextArea label="Question" value={question} onChange={(e) => setQuestion(e.target.value)} rows={2} maxLength={2000} />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {MODES.map((m) => {
            const on = modes.includes(m.value);
            return (
              <button
                key={m.value}
                onClick={() => setModes((prev) => (on ? prev.filter((x) => x !== m.value) : [...prev, m.value]))}
                aria-pressed={on}
                className={cn("flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm ring-1 transition-all", on ? "bg-white shadow-card ring-graphite-900/10" : "text-graphite-400 ring-graphite-900/[0.06] line-through")}
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: on ? MODE_COLOR[m.value] : "#BFB29C" }} />
                {m.label}
              </button>
            );
          })}
          <label className="ml-1 flex items-center gap-2 text-sm text-graphite-700">
            <input type="checkbox" checked={evaluate} onChange={(e) => setEvaluate(e.target.checked)} className="h-4 w-4 accent-persimmon-500" />
            Score answers with LLM judge
          </label>
          <button onClick={() => setShowTruth((s) => !s)} className="flex items-center gap-1.5 text-sm text-cobalt-700 hover:text-cobalt-500">
            <Target className="h-4 w-4" /> Ground truth {showTruth ? "on" : "(optional)"}
            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showTruth && "rotate-180")} />
          </button>
          <div className="ml-auto">
            {busy ? (
              <Button variant="dark" icon={<Square className="h-3.5 w-3.5 fill-current" />} onClick={() => abort.current?.abort()}>
                Stop
              </Button>
            ) : (
              <Button icon={<Play className="h-4 w-4" />} onClick={run} disabled={!question.trim() || !modes.length}>
                Run comparison
              </Button>
            )}
          </div>
        </div>

        <AnimatePresence initial={false}>
          {showTruth && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
              <div className="mt-5 grid gap-4 border-t hairline pt-5 md:grid-cols-2">
                <TextArea label="Expected answer" hint="Used to score correctness." value={expectedAnswer} onChange={(e) => setExpectedAnswer(e.target.value)} rows={4} />
                <div>
                  <div className="flex items-baseline justify-between">
                    <p className="text-[0.8rem] font-medium text-graphite-800">Relevant documents</p>
                    <label className="flex items-center gap-2 text-xs text-graphite-600">
                      K
                      <input type="number" min={1} max={10} value={k} onChange={(e) => setK(Math.max(1, Math.min(10, Number(e.target.value) || 1)))} className="w-14 rounded-md bg-white px-2 py-1 text-sm shadow-inset" />
                    </label>
                  </div>
                  <p className="text-xs text-graphite-500">Enables Precision@K, Recall@K and MRR.</p>
                  <ul className="scrollbar-thin mt-2 max-h-40 space-y-1 overflow-y-auto rounded-lg bg-white/60 p-2 ring-1 ring-graphite-900/[0.06]">
                    {(docs.data ?? []).map((d) => (
                      <li key={d.id}>
                        <label className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-white">
                          <input type="checkbox" className="accent-persimmon-500" checked={expectedDocs.includes(d.id)} onChange={(e) => setExpectedDocs((prev) => (e.target.checked ? [...prev, d.id] : prev.filter((x) => x !== d.id)))} />
                          <span className="truncate">{d.filename}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </Card>

      {shown.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-graphite-900/15 px-6 py-14 text-center">
          <FlaskConical className="mx-auto h-6 w-6 text-graphite-400" />
          <p className="mt-3 font-display text-xl">Compare retrieval strategies side by side</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-graphite-500">
            Every mode answers from the same workspace with the same settings, so differences come from retrieval alone.
          </p>
        </div>
      ) : (
        <>
          <div className={cn("grid gap-4", shown.length === 3 ? "xl:grid-cols-3" : shown.length === 2 ? "lg:grid-cols-2" : "")}>
            {shown.map((m) => (
              <ResultColumn key={m.value} mode={m.value} label={m.label} result={results[m.value]} expectedDocs={showTruth ? expectedDocs : []} siblings={results} />
            ))}
          </div>
          {!busy && Object.values(results).filter((r) => r.scores && !r.error).length > 1 && <ScoreChart results={results} />}
        </>
      )}

      <section>
        <div className="flex items-center gap-2 border-b hairline pb-3">
          <History className="h-4 w-4 text-graphite-500" />
          <h2 className="font-display text-lg">Previous comparisons</h2>
        </div>
        {history.isLoading ? (
          <Skeleton className="mt-4 h-20 w-full rounded-xl" />
        ) : !history.data?.length ? (
          <p className="mt-4 text-sm text-graphite-500">Comparisons you run are saved here.</p>
        ) : (
          <ul className="mt-3 divide-y divide-graphite-900/[0.06]">
            {history.data.map((h) => (
              <li key={h.id}>
                <button onClick={() => loadPast(h.id)} className="flex w-full items-center gap-4 rounded-lg px-2 py-3 text-left transition-colors hover:bg-white/60">
                  <span className="min-w-0 flex-1 truncate text-sm text-graphite-800">{h.question}</span>
                  <span className="flex gap-1">
                    {h.modes.map((m) => (
                      <span key={m} className="h-2 w-2 rounded-full" style={{ backgroundColor: MODE_COLOR[m] }} title={m} />
                    ))}
                  </span>
                  <span className="w-24 text-right text-xs text-graphite-500">{timeAgo(h.created_at)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ResultColumn({
  mode,
  label,
  result,
  expectedDocs,
  siblings,
}: {
  mode: RetrievalMode;
  label: string;
  result?: ModeResult;
  expectedDocs: string[];
  siblings: Record<string, ModeResult>;
}) {
  const [tab, setTab] = useState<"answer" | "evidence">("answer");
  const best = useMemo(() => {
    const out: Record<string, number> = {};
    for (const metric of METRICS) {
      const vals = Object.values(siblings).map((s) => s.scores?.[metric.key]).filter((v): v is number => typeof v === "number");
      if (vals.length > 1) out[metric.key] = Math.max(...vals);
    }
    return out;
  }, [siblings]);
  const color = MODE_COLOR[mode];

  return (
    <Card className="flex flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b hairline px-5 py-3.5" style={{ boxShadow: `inset 0 3px 0 ${color}` }}>
        <span className="font-display text-lg">{label}</span>
        {result?.metrics && <span className="ml-auto font-mono text-xs text-graphite-500">{formatDuration(result.metrics.latency_ms)}</span>}
      </div>

      {!result ? (
        <div className="space-y-3 p-5">
          <p className="flex items-center gap-2 text-sm text-graphite-600">
            <Loader2 className="h-4 w-4 animate-spin" style={{ color }} /> Retrieving and answering…
          </p>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : result.error ? (
        <div className="m-5 flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {result.error}
        </div>
      ) : (
        <>
          <dl className="grid grid-cols-4 gap-px bg-graphite-900/[0.06] text-center">
            {[
              ["Retrieval", formatDuration(result.metrics!.retrieval_ms)],
              ["Generation", formatDuration(result.metrics!.generation_ms)],
              ["Tokens", formatNumber(result.metrics!.input_tokens + result.metrics!.output_tokens)],
              ["Cost", result.metrics!.cost_usd != null ? `$${result.metrics!.cost_usd.toFixed(4)}` : "—"],
            ].map(([k, v]) => (
              <div key={k} className="bg-sand-50 px-2 py-2.5">
                <dd className="font-mono text-sm tabular-nums">{v}</dd>
                <dt className="font-mono text-[0.55rem] uppercase tracking-wider text-graphite-500">{k}</dt>
              </div>
            ))}
          </dl>

          {result.scores && Object.keys(result.scores).length > 1 && (
            <div className="space-y-1.5 border-b hairline px-5 py-4">
              {METRICS.filter((m) => result.scores![m.key] !== undefined && result.scores![m.key] !== null).map((m) => (
                <div key={m.key} className="grid grid-cols-[110px_1fr] items-center gap-2" title={m.help}>
                  <span className="text-xs text-graphite-600">{m.label}</span>
                  <ScoreBar value={result.scores![m.key] as number} color={color} best={best[m.key] === result.scores![m.key]} />
                </div>
              ))}
              {result.scores.judge_rationale && <p className="pt-2 text-xs italic leading-relaxed text-graphite-500">“{result.scores.judge_rationale}”</p>}
              {!!result.scores.unsupported_claims?.length && (
                <div className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-800">
                  <p className="font-medium">Unsupported claims</p>
                  <ul className="mt-1 list-disc pl-4">
                    {result.scores.unsupported_claims.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <nav className="flex gap-1 px-4 pt-3">
            {(["answer", "evidence"] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={cn("rounded-md px-2.5 py-1 text-xs capitalize", tab === t ? "bg-graphite-900 text-sand-100" : "text-graphite-600 hover:bg-graphite-900/5")}>
                {t === "evidence" ? `Evidence · ${result.sources?.length ?? 0} sources · ${result.graph?.facts?.length ?? 0} facts` : "Answer"}
              </button>
            ))}
          </nav>
          <div className="scrollbar-thin max-h-[520px] flex-1 overflow-y-auto px-5 pb-5 pt-3">
            {tab === "answer" ? (
              <AnswerMarkdown content={result.answer ?? ""} sources={result.sources ?? []} onCite={(s) => window.open(sourceHref(s), "_blank")} />
            ) : (
              <div className="space-y-4">
                <ul className="space-y-1.5">
                  {result.sources?.map((s) => (
                    <li key={s.index}>
                      <Link to={sourceHref(s)} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-white">
                        <span className={cn("flex h-5 min-w-5 items-center justify-center rounded font-mono text-[0.6rem] font-semibold", s.cited ? "bg-persimmon-100 text-persimmon-600" : "bg-graphite-900/5 text-graphite-500")}>{s.index}</span>
                        <FileText className="h-3.5 w-3.5 text-graphite-400" />
                        <span className="min-w-0 flex-1 truncate">{s.filename}</span>
                        {expectedDocs.includes(s.document_id) && <span className="rounded bg-emerald-50 px-1.5 font-mono text-[0.55rem] uppercase text-emerald-700">relevant</span>}
                        <span className="font-mono text-[0.6rem] text-graphite-400">{s.origins.join("+")}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
                {!!result.graph?.paths?.length && (
                  <div>
                    <p className="eyebrow mb-2">Graph paths</p>
                    {result.graph.paths.slice(0, 3).map((path, i) => (
                      <p key={i} className="mb-1.5 flex flex-wrap items-center gap-1 text-xs">
                        {path.map((step, j) =>
                          step.name ? (
                            <span key={j} className="inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 shadow-card">
                              <EntitySwatch type={step.type} size={7} /> {step.name}
                            </span>
                          ) : (
                            <span key={j} className="font-mono text-[0.58rem] uppercase text-cobalt-700">{relationLabel(step.type)}</span>
                          ),
                        )}
                      </p>
                    ))}
                  </div>
                )}
                <div>
                  <p className="eyebrow mb-2">Retrieval steps</p>
                  <ol className="space-y-1 text-xs">
                    {result.steps?.map((s) => (
                      <li key={s.name} className="flex gap-2">
                        <span className="font-medium text-graphite-800">{s.label}</span>
                        <span className="min-w-0 flex-1 truncate text-graphite-500">{s.detail}</span>
                        <span className="font-mono text-graphite-400">{formatDuration(s.ms)}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

function ScoreChart({ results }: { results: Record<string, ModeResult> }) {
  const modes = MODES.filter((m) => results[m.value]?.scores && !results[m.value].error);
  const data = METRICS.map((metric) => {
    const row: Record<string, string | number | null> = { metric: metric.label };
    for (const m of modes) {
      const v = results[m.value].scores?.[metric.key];
      row[m.value] = typeof v === "number" ? Number(v.toFixed(3)) : null;
    }
    return row;
  }).filter((row) => modes.some((m) => row[m.value] !== null));
  if (!data.length) return null;
  return (
    <Card className="p-5">
      <p className="eyebrow">Measured on this question</p>
      <div className="mt-3 h-72">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} barCategoryGap="22%">
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(32,33,36,0.08)" vertical={false} />
            <XAxis dataKey="metric" tick={{ fontSize: 11, fill: "#55565C" }} tickLine={false} axisLine={false} interval={0} />
            <YAxis domain={[0, 1]} tick={{ fontSize: 11, fill: "#76777D" }} tickLine={false} axisLine={false} width={30} />
            <Tooltip cursor={{ fill: "rgba(32,33,36,0.04)" }} contentStyle={{ borderRadius: 10, border: "1px solid rgba(32,33,36,0.1)", fontSize: 12 }} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            {modes.map((m) => (
              <Bar key={m.value} dataKey={m.value} name={m.label} fill={MODE_COLOR[m.value]} radius={[4, 4, 0, 0]} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-xs text-graphite-500">One question is an anecdote. Use Evaluation to measure across a dataset.</p>
    </Card>
  );
}
