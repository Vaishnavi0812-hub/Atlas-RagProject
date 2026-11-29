import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, CheckCircle2, FileText, Info, TriangleAlert } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { MODE_COLOR, pct } from "@/components/lab/metrics";
import { useWorkspaceIds } from "@/hooks/useDocuments";
import { api, type RetrievalMode, type WorkspaceAnalytics } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDuration, formatNumber, timeAgo } from "@/lib/format";
import { ease, staggerContainer } from "@/lib/motion";

const WINDOWS = [7, 30, 90] as const;

const MODE_LABEL: Record<RetrievalMode, string> = { standard: "Standard RAG", graph: "GraphRAG", hybrid: "Hybrid GraphRAG" };

const OPERATION_LABEL: Record<string, string> = {
  answer: "Chat answers",
  query_analysis: "Query analysis",
  follow_ups: "Follow-up suggestions",
  extraction: "Graph extraction",
  embedding: "Embeddings",
  comparison: "Comparison Lab",
  evaluation_answer: "Evaluation answers",
  evaluation_judge: "Evaluation judge",
};

const compact = (n: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const dayLabel = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

const AXIS = { fontSize: 11, fill: "#76777D" };
const TOOLTIP = {
  cursor: { fill: "rgba(32,33,36,0.04)" },
  contentStyle: { borderRadius: 10, border: "1px solid rgba(32,33,36,0.1)", fontSize: 12, boxShadow: "0 8px 24px rgba(32,33,36,0.08)" },
  labelFormatter: (v: string) => dayLabel(v),
};

// ---------------------------------------------------------------- building blocks

function SectionTitle({ eyebrow, title, aside }: { eyebrow: string; title: string; aside?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2 className="mt-1.5 font-display text-xl text-graphite-900">{title}</h2>
      </div>
      {aside}
    </div>
  );
}

function Kpi({ label, value, detail, accent }: { label: string; value: string; detail: ReactNode; accent?: string }) {
  return (
    <Card className="p-5">
      <p className="text-xs font-medium text-graphite-500">{label}</p>
      <p className="mt-3 font-display text-[2.1rem] leading-none tracking-[-0.02em] text-graphite-900" style={accent ? { color: accent } : undefined}>
        {value}
      </p>
      <p className="mt-2.5 text-xs leading-relaxed text-graphite-500">{detail}</p>
    </Card>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-[0.7rem] font-medium uppercase tracking-[0.12em] text-graphite-400">{label}</p>
      <p className="mt-1.5 font-mono text-lg tabular-nums text-graphite-900">{value}</p>
      {detail && <p className="mt-0.5 truncate text-xs text-graphite-500">{detail}</p>}
    </div>
  );
}

function Meter({ value, max, color, delay = 0 }: { value: number; max: number; color: string; delay?: number }) {
  const width = max > 0 ? Math.max(1.5, (value / max) * 100) : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-graphite-900/[0.06]">
      <motion.div className="h-full rounded-full" style={{ backgroundColor: color }} initial={{ width: 0 }} animate={{ width: `${width}%` }} transition={{ duration: 0.7, ease, delay }} />
    </div>
  );
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-graphite-500">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[3px]" style={{ backgroundColor: i.color }} /> {i.label}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- sections

function ActivityCharts({ data }: { data: WorkspaceAnalytics }) {
  const series = data.daily.map((d) => ({ ...d, answered: d.questions - d.errors }));
  const ticks = data.window_days > 31 ? Math.ceil(series.length / 8) : data.window_days > 7 ? 3 : 0;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card className="p-5">
        <SectionTitle eyebrow="Activity" title="Questions per day" aside={<Legend items={[{ label: "Answered", color: "#202124" }, { label: "Failed", color: "#FF7849" }]} />} />
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={series} barCategoryGap="18%">
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(32,33,36,0.07)" vertical={false} />
              <XAxis dataKey="date" tickFormatter={dayLabel} tick={AXIS} tickLine={false} axisLine={false} interval={ticks} minTickGap={8} />
              <YAxis allowDecimals={false} tick={AXIS} tickLine={false} axisLine={false} width={28} />
              <Tooltip {...TOOLTIP} />
              <Bar dataKey="answered" name="Answered" stackId="q" fill="#202124" radius={[0, 0, 0, 0]} maxBarSize={28} />
              <Bar dataKey="errors" name="Failed" stackId="q" fill="#FF7849" radius={[3, 3, 0, 0]} maxBarSize={28} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
      <Card className="p-5">
        <SectionTitle eyebrow="Consumption" title="AI tokens per day" aside={<Legend items={[{ label: "Input + output tokens", color: "#4776D0" }]} />} />
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={series} barCategoryGap="18%">
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(32,33,36,0.07)" vertical={false} />
              <XAxis dataKey="date" tickFormatter={dayLabel} tick={AXIS} tickLine={false} axisLine={false} interval={ticks} minTickGap={8} />
              <YAxis tickFormatter={compact} tick={AXIS} tickLine={false} axisLine={false} width={40} />
              <Tooltip {...TOOLTIP} formatter={(v: number) => [formatNumber(v), "Tokens"]} />
              <Bar dataKey="tokens" name="Tokens" fill="#4776D0" radius={[3, 3, 0, 0]} maxBarSize={28} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
    </div>
  );
}

function ModeBreakdown({ data }: { data: WorkspaceAnalytics }) {
  const max = Math.max(0, ...data.modes.map((m) => (m.avg_retrieval_ms ?? 0) + (m.avg_generation_ms ?? 0)));
  return (
    <Card className="p-5">
      <SectionTitle eyebrow="Retrieval" title="Modes in use" aside={<Legend items={[{ label: "Retrieval", color: "rgba(32,33,36,0.22)" }, { label: "Generation", color: "#202124" }]} />} />
      {data.modes.length === 0 ? (
        <p className="py-8 text-center text-sm text-graphite-500">No answered questions in this window.</p>
      ) : (
        <div className="space-y-5">
          {data.modes.map((m, i) => {
            const ret = m.avg_retrieval_ms ?? 0;
            const gen = m.avg_generation_ms ?? 0;
            return (
              <div key={m.mode}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="flex items-center gap-2 text-sm font-medium text-graphite-900">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: MODE_COLOR[m.mode] }} /> {MODE_LABEL[m.mode] ?? m.mode}
                  </span>
                  <span className="font-mono text-xs tabular-nums text-graphite-500">{m.questions} {m.questions === 1 ? "question" : "questions"}</span>
                </div>
                <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-graphite-900/[0.05]" title={`Retrieval ${formatDuration(m.avg_retrieval_ms)} · generation ${formatDuration(m.avg_generation_ms)}`}>
                  <motion.div className="h-full bg-graphite-900/25" initial={{ width: 0 }} animate={{ width: max ? `${(ret / max) * 100}%` : 0 }} transition={{ duration: 0.7, ease, delay: i * 0.08 }} />
                  <motion.div className="h-full" style={{ backgroundColor: MODE_COLOR[m.mode] }} initial={{ width: 0 }} animate={{ width: max ? `${(gen / max) * 100}%` : 0 }} transition={{ duration: 0.7, ease, delay: i * 0.08 + 0.1 }} />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-graphite-500 sm:grid-cols-4">
                  <span>Avg <b className="font-medium text-graphite-800">{formatDuration(m.avg_latency_ms)}</b></span>
                  <span>p95 <b className="font-medium text-graphite-800">{formatDuration(m.p95_latency_ms)}</b></span>
                  <span>Sources <b className="font-medium text-graphite-800">{m.avg_sources ?? "—"}</b></span>
                  <span>Helpful <b className="font-medium text-graphite-800">{pct(m.helpful_rate)}</b></span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function UsageBreakdown({ data }: { data: WorkspaceAnalytics }) {
  const tokens = (o: WorkspaceAnalytics["operations"][number]) => o.input_tokens + o.output_tokens;
  const max = Math.max(0, ...data.operations.map(tokens));
  return (
    <Card className="p-5">
      <SectionTitle eyebrow="AI usage" title="Where tokens go" />
      {data.operations.length === 0 ? (
        <p className="py-8 text-center text-sm text-graphite-500">No AI calls in this window.</p>
      ) : (
        <div className="space-y-3.5">
          {data.operations.map((o, i) => (
            <div key={o.operation}>
              <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
                <span className="truncate text-graphite-800">{OPERATION_LABEL[o.operation] ?? o.operation}</span>
                <span className="shrink-0 font-mono text-xs tabular-nums text-graphite-500">
                  {tokens(o) ? compact(tokens(o)) : "—"} · {o.requests} req · {formatDuration(o.avg_latency_ms)}
                </span>
              </div>
              <Meter value={tokens(o)} max={max} color="#4776D0" delay={i * 0.05} />
            </div>
          ))}
          {data.models.length > 0 && (
            <div className="!mt-5 border-t hairline pt-4">
              <p className="text-[0.7rem] font-medium uppercase tracking-[0.12em] text-graphite-400">Models</p>
              <ul className="mt-2 space-y-1.5">
                {data.models.map((m) => (
                  <li key={m.model} className="flex items-center justify-between gap-3 text-xs">
                    <span className="truncate font-mono text-graphite-700">{m.model}</span>
                    <span className="shrink-0 font-mono tabular-nums text-graphite-500">
                      {formatNumber(m.requests)} req{m.tokens ? ` · ${compact(m.tokens)} tokens` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function IngestionHealth({ data }: { data: WorkspaceAnalytics }) {
  const { by_type, failures } = data.ingestion;
  return (
    <Card className="p-5">
      <SectionTitle eyebrow="Ingestion" title="Processing health" />
      {by_type.length === 0 ? (
        <p className="py-8 text-center text-sm text-graphite-500">No documents uploaded yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[0.7rem] uppercase tracking-[0.12em] text-graphite-400">
              <th className="pb-2 font-medium">Type</th>
              <th className="pb-2 text-right font-medium">Processed</th>
              <th className="pb-2 text-right font-medium">Avg time</th>
            </tr>
          </thead>
          <tbody>
            {by_type.map((t) => (
              <tr key={t.file_type} className="border-t hairline">
                <td className="py-2 font-mono text-xs uppercase text-graphite-700">{t.file_type}</td>
                <td className="py-2 text-right font-mono text-xs tabular-nums text-graphite-700">
                  {t.processed}/{t.documents}
                </td>
                <td className="py-2 text-right font-mono text-xs tabular-nums text-graphite-700">{formatDuration(t.avg_processing_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="mt-4 border-t hairline pt-4">
        {failures.length === 0 ? (
          <p className="flex items-center gap-2 text-xs text-graphite-500">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> No failed documents.
          </p>
        ) : (
          <ul className="space-y-2">
            {failures.map((f) => (
              <li key={f.document_id}>
                <Link to={`/documents?doc=${f.document_id}`} className="flex items-start gap-2 rounded-lg p-1.5 text-xs transition-colors hover:bg-sand-50">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-persimmon-600" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-graphite-800">{f.filename}</span>
                    <span className="block truncate text-graphite-500">
                      Failed at {f.stage}
                      {f.error ? ` — ${f.error}` : ""}
                      {f.at ? ` · ${timeAgo(f.at)}` : ""}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function TopDocuments({ data }: { data: WorkspaceAnalytics }) {
  const max = Math.max(0, ...data.top_documents.map((d) => d.retrievals));
  return (
    <Card className="p-5">
      <SectionTitle eyebrow="Knowledge" title="Most relied-on documents" aside={<Legend items={[{ label: "Cited in answer", color: "#FF7849" }, { label: "Retrieved", color: "rgba(32,33,36,0.14)" }]} />} />
      {data.top_documents.length === 0 ? (
        <p className="py-8 text-center text-sm text-graphite-500">No documents have been retrieved in this window.</p>
      ) : (
        <ul className="space-y-3.5">
          {data.top_documents.map((d, i) => (
            <li key={d.document_id}>
              <Link to={`/documents?doc=${d.document_id}`} className="group block">
                <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
                  <span className="flex min-w-0 items-center gap-1.5 text-graphite-800 group-hover:text-cobalt-700">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-graphite-400" />
                    <span className="truncate">{d.filename}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-graphite-500">
                    {d.citations} cited · {d.retrievals} retrieved
                  </span>
                </div>
                <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-graphite-900/[0.05]">
                  <motion.div className="absolute inset-y-0 left-0 rounded-full bg-graphite-900/[0.14]" initial={{ width: 0 }} animate={{ width: `${max ? (d.retrievals / max) * 100 : 0}%` }} transition={{ duration: 0.7, ease, delay: i * 0.05 }} />
                  <motion.div className="absolute inset-y-0 left-0 rounded-full bg-persimmon-500" initial={{ width: 0 }} animate={{ width: `${max ? (d.citations / max) * 100 : 0}%` }} transition={{ duration: 0.7, ease, delay: i * 0.05 + 0.1 }} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- page

function LoadingState() {
  return (
    <div className="space-y-5">
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-36 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-24 rounded-2xl" />
      <div className="grid gap-5 lg:grid-cols-2">
        <Skeleton className="h-72 rounded-2xl" />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
    </div>
  );
}

export function AnalyticsPage() {
  const { orgId, wsId } = useWorkspaceIds();
  const [days, setDays] = useState<(typeof WINDOWS)[number]>(30);
  const query = useQuery({
    queryKey: ["analytics", orgId, wsId, days],
    queryFn: () => api.analytics(orgId!, wsId!, days),
    enabled: Boolean(orgId && wsId),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const data = query.data;
  const k = data?.kpis;
  const empty = k && k.questions === 0 && k.documents === 0 && k.ai_requests === 0;

  return (
    <div className="space-y-10">
      <PageHeader
        eyebrow="Intelligence · Analytics"
        title="Analytics"
        description="Usage, answer performance, ingestion health and AI consumption for this workspace, computed from recorded activity."
        actions={
          <div role="radiogroup" aria-label="Time window" className="inline-flex rounded-xl bg-graphite-900/[0.05] p-1">
            {WINDOWS.map((w) => (
              <button
                key={w}
                role="radio"
                aria-checked={days === w}
                onClick={() => setDays(w)}
                className={cn(
                  "relative rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors",
                  days === w ? "text-graphite-900" : "text-graphite-500 hover:text-graphite-800",
                )}
              >
                {days === w && <motion.span layoutId="analytics-window" className="absolute inset-0 rounded-lg bg-white shadow-card" transition={{ type: "spring", stiffness: 420, damping: 36 }} />}
                <span className="relative">{w} days</span>
              </button>
            ))}
          </div>
        }
      />

      {query.isLoading && <LoadingState />}
      {query.isError && <EmptyState icon={BarChart3} title="Analytics are unavailable" description={(query.error as Error).message} />}

      {data && k && empty && (
        <EmptyState
          icon={BarChart3}
          title="Nothing to chart yet"
          description="Metrics appear here as documents are processed and questions are asked in this workspace."
        />
      )}

      {data && k && !empty && (
        <motion.div key={days} variants={staggerContainer} initial="initial" animate="animate" className={cn("space-y-5 transition-opacity", query.isFetching && query.isPlaceholderData && "opacity-60")}>
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi
              label="Questions answered"
              value={formatNumber(k.answered)}
              detail={k.questions ? <>{pct(k.answer_success_rate)} of {formatNumber(k.questions)} asked · {k.active_users} {k.active_users === 1 ? "person" : "people"}</> : "No questions in this window"}
            />
            <Kpi
              label="Average answer time"
              value={formatDuration(k.avg_latency_ms)}
              detail={<>p95 {formatDuration(k.p95_latency_ms)} · first token {formatDuration(k.avg_first_token_ms)}</>}
            />
            <Kpi
              label="Rated helpful"
              value={pct(k.helpful_rate)}
              accent={k.helpful_rate !== null ? undefined : "#A6A7AB"}
              detail={k.helpful + k.not_helpful ? <>{k.helpful} helpful · {k.not_helpful} not helpful</> : "No answer ratings yet"}
            />
            <Kpi
              label="AI tokens"
              value={compact(k.input_tokens + k.output_tokens)}
              detail={
                <>
                  {formatNumber(k.ai_requests)} requests · {k.cost_usd !== null ? `≈ $${k.cost_usd.toFixed(2)}` : "set token prices to estimate cost"}
                </>
              }
            />
          </div>

          <Card className="grid grid-cols-2 gap-5 p-5 md:grid-cols-3 xl:grid-cols-6">
            <Stat label="Documents" value={`${k.documents_processed}/${k.documents}`} detail={`${pct(k.ingestion_success_rate)} success${k.documents_pending ? ` · ${k.documents_pending} in progress` : ""}`} />
            <Stat label="Avg processing" value={formatDuration(k.avg_processing_ms)} detail="per document" />
            <Stat label="Chunks" value={formatNumber(k.chunks)} detail="indexed passages" />
            <Stat label="Entities" value={formatNumber(k.entities)} detail="in the knowledge graph" />
            <Stat label="Relationships" value={formatNumber(k.relationships)} detail="evidence-backed" />
            <Stat label="Citation rate" value={pct(k.citation_rate)} detail="retrieved sources cited" />
          </Card>

          <ActivityCharts data={data} />

          <div className="grid gap-5 lg:grid-cols-2">
            <ModeBreakdown data={data} />
            <UsageBreakdown data={data} />
          </div>

          <div className="grid gap-5 lg:grid-cols-[1fr_1.3fr]">
            <IngestionHealth data={data} />
            <TopDocuments data={data} />
          </div>

          <p className="flex items-start gap-2 text-xs leading-relaxed text-graphite-500">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Question and token figures cover the last {data.window_days} days; document and knowledge-graph totals are all-time. Latency is measured end to end
            for completed answers. Updated {timeAgo(data.generated_at)}.
          </p>
        </motion.div>
      )}
    </div>
  );
}
