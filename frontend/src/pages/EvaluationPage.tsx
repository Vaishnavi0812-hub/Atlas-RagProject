import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChevronDown, Database, FlaskConical, Loader2, Play, Plus, Sparkles, Star, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { TextArea, TextField } from "@/components/ui/Field";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";
import { MODES } from "@/components/chat/modes";
import { METRICS, MODE_COLOR, ScoreBar, num, pct } from "@/components/lab/metrics";
import { FormError } from "@/components/auth/AuthLayout";
import { useDocuments, useWorkspaceIds } from "@/hooks/useDocuments";
import { api, type EvalResult, type EvalRun, type RetrievalMode } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDuration, formatNumber, timeAgo } from "@/lib/format";

const keys = {
  datasets: (ws: string) => ["workspace", ws, "eval", "datasets"] as const,
  dataset: (ws: string, id: string) => ["workspace", ws, "eval", "dataset", id] as const,
  runs: (ws: string) => ["workspace", ws, "eval", "runs"] as const,
  run: (ws: string, id: string) => ["workspace", ws, "eval", "run", id] as const,
};

export function EvaluationPage() {
  const { orgId, wsId, workspace } = useWorkspaceIds();
  const qc = useQueryClient();
  const toast = useToast();
  const canEdit = !!workspace?.permissions.can_edit;
  const [datasetId, setDatasetId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [starting, setStarting] = useState(false);

  const datasets = useQuery({ queryKey: keys.datasets(wsId ?? "none"), queryFn: () => api.evaluation.datasets(orgId!, wsId!), enabled: !!orgId && !!wsId });
  const runs = useQuery({
    queryKey: keys.runs(wsId ?? "none"),
    queryFn: () => api.evaluation.runs(orgId!, wsId!),
    enabled: !!orgId && !!wsId,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "queued" || r.status === "running") ? 2000 : false),
  });

  useEffect(() => {
    if (!datasetId && datasets.data?.length) setDatasetId(datasets.data[0].id);
  }, [datasets.data, datasetId]);
  useEffect(() => {
    if (!runId && runs.data?.length) setRunId(runs.data[0].id);
  }, [runs.data, runId]);

  const sample = useMutation({
    mutationFn: () => api.evaluation.createSample(orgId!, wsId!),
    onSuccess: (ds) => {
      qc.invalidateQueries({ queryKey: keys.datasets(wsId!) });
      setDatasetId(ds.id);
      toast({ title: "Sample dataset created", description: `${ds.questions} questions with expected answers and source documents.` });
    },
    onError: (e: Error) => toast({ title: "Couldn’t create the sample dataset", description: e.message, tone: "error" }),
  });

  const noData = datasets.data && datasets.data.length === 0;

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow={`Intelligence · ${workspace?.name ?? "Evaluation"}`}
        title="Evaluation"
        description="Measure retrieval and answer quality on questions with known answers. Every number here comes from an actual run."
        actions={
          canEdit && (
            <>
              <Button variant="secondary" icon={<Sparkles className="h-4 w-4" />} loading={sample.isPending} onClick={() => sample.mutate()}>
                Sample dataset
              </Button>
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
                New dataset
              </Button>
            </>
          )
        }
      />

      {noData ? (
        <EmptyState
          icon={FlaskConical}
          title="No evaluation datasets yet"
          description="Create a dataset of questions with expected answers and the documents that contain them, or start from the Northwind sample questions."
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
          <aside>
            <p className="eyebrow mb-2">Datasets</p>
            <ul className="space-y-1">
              {datasets.isLoading && <Skeleton className="h-16 w-full rounded-xl" />}
              {datasets.data?.map((d) => (
                <li key={d.id}>
                  <button
                    onClick={() => setDatasetId(d.id)}
                    className={cn("flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors", d.id === datasetId ? "bg-white shadow-card ring-1 ring-graphite-900/[0.06]" : "hover:bg-white/60")}
                  >
                    <Database className={cn("mt-0.5 h-4 w-4 shrink-0", d.id === datasetId ? "text-persimmon-600" : "text-graphite-400")} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{d.name}</span>
                      <span className="block text-xs text-graphite-500">{d.questions} question{d.questions === 1 ? "" : "s"}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <div className="min-w-0 space-y-6">
            {datasetId && <DatasetPanel datasetId={datasetId} canEdit={canEdit} onRun={() => setStarting(true)} onDeleted={() => setDatasetId(null)} />}
          </div>
        </div>
      )}

      {!!runs.data?.length && (
        <section className="space-y-4">
          <div className="border-b hairline pb-3">
            <p className="eyebrow">Experiments</p>
            <h2 className="mt-1 font-display text-2xl">Runs</h2>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {runs.data.map((r) => (
              <RunChip key={r.id} run={r} active={r.id === runId} onClick={() => setRunId(r.id)} />
            ))}
          </div>
          {runId && <RunDetail runId={runId} canEdit={canEdit} onDeleted={() => setRunId(null)} />}
        </section>
      )}

      <NewDatasetModal open={creating} onClose={() => setCreating(false)} onCreated={(id) => setDatasetId(id)} />
      {datasetId && (
        <StartRunModal
          open={starting}
          datasetId={datasetId}
          onClose={() => setStarting(false)}
          onStarted={(id) => {
            setRunId(id);
            qc.invalidateQueries({ queryKey: keys.runs(wsId!) });
          }}
        />
      )}
    </div>
  );
}

function RunChip({ run, active, onClick }: { run: EvalRun; active: boolean; onClick: () => void }) {
  const live = run.status === "queued" || run.status === "running";
  return (
    <button onClick={onClick} className={cn("min-w-[220px] rounded-xl px-3.5 py-2.5 text-left ring-1 transition-all", active ? "bg-white shadow-card ring-persimmon-500" : "bg-white/50 ring-graphite-900/10 hover:bg-white")}>
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{run.name}</span>
        {live ? <Loader2 className="h-3.5 w-3.5 animate-spin text-cobalt-500" /> : <Badge tone={run.status === "completed" ? "success" : "danger"}>{run.status}</Badge>}
      </span>
      <span className="mt-1 flex items-center gap-2 text-xs text-graphite-500">
        {run.modes.map((m) => (
          <span key={m} className="h-2 w-2 rounded-full" style={{ backgroundColor: MODE_COLOR[m] }} />
        ))}
        {live ? `${run.progress}/${run.total}` : timeAgo(run.created_at)}
      </span>
      {live && (
        <span className="mt-2 block h-1 overflow-hidden rounded-full bg-cobalt-100">
          <motion.span className="block h-full bg-cobalt-500" animate={{ width: `${(run.progress / Math.max(run.total, 1)) * 100}%` }} />
        </span>
      )}
    </button>
  );
}

// ---------------------------------------------------------------- dataset

function DatasetPanel({ datasetId, canEdit, onRun, onDeleted }: { datasetId: string; canEdit: boolean; onRun: () => void; onDeleted: () => void }) {
  const { orgId, wsId } = useWorkspaceIds();
  const qc = useQueryClient();
  const docs = useDocuments({});
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const ds = useQuery({ queryKey: keys.dataset(wsId ?? "none", datasetId), queryFn: () => api.evaluation.dataset(orgId!, wsId!, datasetId), enabled: !!orgId && !!wsId });
  const docName = useMemo(() => new Map((docs.data ?? []).map((d) => [d.id, d.filename])), [docs.data]);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.dataset(wsId!, datasetId) });
    qc.invalidateQueries({ queryKey: keys.datasets(wsId!) });
  };
  const removeQ = useMutation({ mutationFn: (id: string) => api.evaluation.removeQuestion(orgId!, wsId!, datasetId, id), onSuccess: refresh });
  const removeDs = useMutation({
    mutationFn: () => api.evaluation.removeDataset(orgId!, wsId!, datasetId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.datasets(wsId!) });
      setDeleting(false);
      onDeleted();
    },
  });

  if (ds.isLoading || !ds.data) return <Skeleton className="h-64 w-full rounded-2xl" />;
  const questions = ds.data.questions;

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start gap-3 border-b hairline p-5">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl">{ds.data.name}</h2>
          {ds.data.description && <p className="mt-1 text-sm text-graphite-600">{ds.data.description}</p>}
        </div>
        {canEdit && (
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setDeleting(true)}>
              Delete
            </Button>
            <Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAdding(true)}>
              Question
            </Button>
            <Button size="sm" icon={<Play className="h-3.5 w-3.5" />} onClick={onRun} disabled={!questions.length}>
              Run evaluation
            </Button>
          </div>
        )}
      </div>
      {questions.length === 0 ? (
        <p className="p-6 text-sm text-graphite-500">Add questions with expected answers and the documents that contain them.</p>
      ) : (
        <ol className="divide-y divide-graphite-900/[0.06]">
          {questions.map((q, i) => (
            <li key={q.id} className="group flex gap-3 px-5 py-3.5">
              <span className="w-5 shrink-0 pt-0.5 font-mono text-xs text-graphite-400">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-graphite-900">{q.question}</p>
                {q.expected_answer && <p className="mt-1 text-xs leading-relaxed text-graphite-600">Expected: {q.expected_answer}</p>}
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {q.expected_document_ids.map((d) => (
                    <span key={d} className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[0.6rem] text-emerald-700">{docName.get(d) ?? "deleted document"}</span>
                  ))}
                  {q.tags.map((t) => (
                    <Badge key={t}>{t}</Badge>
                  ))}
                </div>
              </div>
              {canEdit && (
                <button onClick={() => removeQ.mutate(q.id)} className="h-7 rounded-md p-1.5 text-graphite-400 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 group-hover:opacity-100" aria-label="Delete question">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      <QuestionModal open={adding} datasetId={datasetId} onClose={() => setAdding(false)} onSaved={refresh} />
      <ConfirmDialog open={deleting} onClose={() => setDeleting(false)} onConfirm={() => removeDs.mutate()} loading={removeDs.isPending} title="Delete dataset?" description="Its questions and all runs that used it will be deleted." confirmLabel="Delete dataset" />
    </Card>
  );
}

function QuestionModal({ open, datasetId, onClose, onSaved }: { open: boolean; datasetId: string; onClose: () => void; onSaved: () => void }) {
  const { orgId, wsId } = useWorkspaceIds();
  const docs = useDocuments({ status: "completed" });
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [docIds, setDocIds] = useState<string[]>([]);
  useEffect(() => {
    if (open) {
      setQuestion("");
      setAnswer("");
      setDocIds([]);
    }
  }, [open]);
  const save = useMutation({
    mutationFn: () => api.evaluation.addQuestion(orgId!, wsId!, datasetId, { question, expected_answer: answer || null, expected_document_ids: docIds, tags: [] }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Modal open={open} onClose={onClose} title="Add question" size="lg" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={question.trim().length < 3} onClick={() => save.mutate()}>Add question</Button></>}>
      <div className="space-y-4">
        <FormError message={save.error?.message ?? null} />
        <TextArea label="Question" value={question} onChange={(e) => setQuestion(e.target.value)} rows={2} />
        <TextArea label="Expected answer" hint="Used to score correctness." value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} />
        <div>
          <p className="text-[0.8rem] font-medium text-graphite-800">Documents that contain the answer</p>
          <p className="text-xs text-graphite-500">Ground truth for Precision@K, Recall@K and MRR.</p>
          <ul className="scrollbar-thin mt-2 max-h-48 space-y-1 overflow-y-auto rounded-lg bg-white/60 p-2 ring-1 ring-graphite-900/[0.06]">
            {(docs.data ?? []).map((d) => (
              <li key={d.id}>
                <label className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-white">
                  <input type="checkbox" className="accent-persimmon-500" checked={docIds.includes(d.id)} onChange={(e) => setDocIds((p) => (e.target.checked ? [...p, d.id] : p.filter((x) => x !== d.id)))} />
                  {d.filename}
                </label>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}

function NewDatasetModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const { orgId, wsId } = useWorkspaceIds();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  useEffect(() => {
    if (open) {
      setName("");
      setDescription("");
    }
  }, [open]);
  const create = useMutation({
    mutationFn: () => api.evaluation.createDataset(orgId!, wsId!, name, description || undefined),
    onSuccess: (ds) => {
      qc.invalidateQueries({ queryKey: keys.datasets(wsId!) });
      onCreated(ds.id);
      onClose();
    },
  });
  return (
    <Modal open={open} onClose={onClose} title="New dataset" size="sm" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={create.isPending} disabled={name.trim().length < 2} onClick={() => create.mutate()}>Create</Button></>}>
      <div className="space-y-4">
        <FormError message={create.error?.message ?? null} />
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Supplier risk questions" />
        <TextArea label="Description" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
      </div>
    </Modal>
  );
}

function StartRunModal({ open, datasetId, onClose, onStarted }: { open: boolean; datasetId: string; onClose: () => void; onStarted: (id: string) => void }) {
  const { orgId, wsId } = useWorkspaceIds();
  const [modes, setModes] = useState<RetrievalMode[]>(["standard", "graph", "hybrid"]);
  const [k, setK] = useState(3);
  const [judge, setJudge] = useState(true);
  const start = useMutation({
    mutationFn: () => api.evaluation.startRun(orgId!, wsId!, { dataset_id: datasetId, modes, k, use_judge: judge }),
    onSuccess: (run) => {
      onStarted(run.id);
      onClose();
    },
  });
  return (
    <Modal open={open} onClose={onClose} title="Run evaluation" description="Runs in the background. Every question is answered once per selected mode." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={start.isPending} disabled={!modes.length} onClick={() => start.mutate()}>Start run</Button></>}>
      <div className="space-y-5">
        <FormError message={start.error?.message ?? null} />
        <div>
          <p className="text-[0.8rem] font-medium">Retrieval modes</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {MODES.map((m) => {
              const on = modes.includes(m.value);
              return (
                <button key={m.value} onClick={() => setModes((p) => (on ? p.filter((x) => x !== m.value) : [...p, m.value]))} aria-pressed={on} className={cn("flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm ring-1", on ? "bg-white shadow-card ring-graphite-900/10" : "text-graphite-400 line-through ring-graphite-900/[0.06]")}>
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: MODE_COLOR[m.value] }} /> {m.label}
                </button>
              );
            })}
          </div>
        </div>
        <label className="flex items-center justify-between text-sm">
          <span>
            <span className="font-medium">K for retrieval metrics</span>
            <span className="block text-xs text-graphite-500">Documents considered for Precision@K and Recall@K.</span>
          </span>
          <input type="number" min={1} max={10} value={k} onChange={(e) => setK(Math.max(1, Math.min(10, Number(e.target.value) || 1)))} className="w-16 rounded-md bg-white px-2 py-1.5 shadow-inset" />
        </label>
        <label className="flex items-start justify-between gap-4 text-sm">
          <span>
            <span className="font-medium">LLM judge</span>
            <span className="block text-xs text-graphite-500">Scores faithfulness, relevance and correctness. Adds one model call per answer.</span>
          </span>
          <input type="checkbox" checked={judge} onChange={(e) => setJudge(e.target.checked)} className="mt-1 h-4 w-4 accent-persimmon-500" />
        </label>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- run

function RunDetail({ runId, canEdit, onDeleted }: { runId: string; canEdit: boolean; onDeleted: () => void }) {
  const { orgId, wsId } = useWorkspaceIds();
  const qc = useQueryClient();
  const run = useQuery({
    queryKey: keys.run(wsId ?? "none", runId),
    queryFn: () => api.evaluation.run(orgId!, wsId!, runId),
    enabled: !!orgId && !!wsId,
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "queued" || q.state.data.status === "running") ? 2000 : false),
  });
  const remove = useMutation({
    mutationFn: () => api.evaluation.removeRun(orgId!, wsId!, runId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.runs(wsId!) });
      onDeleted();
    },
  });
  if (run.isLoading || !run.data) return <Skeleton className="h-80 w-full rounded-2xl" />;
  const r = run.data;
  const modes = MODES.filter((m) => r.summary[m.value]);
  const chart = METRICS.map((metric) => {
    const row: Record<string, string | number | null> = { metric: metric.label };
    for (const m of modes) row[m.value] = r.summary[m.value][metric.key];
    return row;
  }).filter((row) => modes.some((m) => row[m.value] !== null));

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-baseline gap-3">
          <h3 className="font-display text-xl">{r.name}</h3>
          <span className="text-xs text-graphite-500">
            K = {r.k} · judge {r.use_judge ? "on" : "off"} · {r.status === "completed" ? `finished ${timeAgo(r.finished_at!)}` : r.status}
          </span>
          {canEdit && (
            <button onClick={() => remove.mutate()} className="ml-auto text-xs text-graphite-500 hover:text-red-600">
              Delete run
            </button>
          )}
        </div>
        {r.error && <p className="mt-2 text-sm text-red-600">{r.error}</p>}
        {(r.status === "running" || r.status === "queued") && (
          <p className="mt-3 flex items-center gap-2 text-sm text-graphite-600">
            <Loader2 className="h-4 w-4 animate-spin text-cobalt-500" /> {r.progress} of {r.total} answers evaluated…
          </p>
        )}

        {chart.length > 0 && (
          <div className="mt-4 h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} barCategoryGap="22%">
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
        )}

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b hairline text-left font-mono text-[0.6rem] uppercase tracking-wider text-graphite-500">
                <th className="py-2 pr-3 font-medium">Mode</th>
                <th className="px-2 font-medium">Retrieval success</th>
                <th className="px-2 font-medium">P@K</th>
                <th className="px-2 font-medium">R@K</th>
                <th className="px-2 font-medium">MRR</th>
                <th className="px-2 font-medium">Faithful</th>
                <th className="px-2 font-medium">Correct</th>
                <th className="px-2 font-medium">Citations</th>
                <th className="px-2 font-medium">Avg latency</th>
                <th className="px-2 font-medium">Tokens</th>
                <th className="px-2 font-medium">Human</th>
              </tr>
            </thead>
            <tbody>
              {modes.map((m) => {
                const s = r.summary[m.value];
                return (
                  <tr key={m.value} className="border-b border-graphite-900/[0.05]">
                    <td className="py-2.5 pr-3">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: MODE_COLOR[m.value] }} /> {m.label}
                      </span>
                      {s.errors > 0 && <span className="ml-2 text-xs text-red-600">{s.errors} errors</span>}
                    </td>
                    <td className="px-2 font-mono tabular-nums">{pct(s.retrieval_success)}</td>
                    <td className="px-2 font-mono tabular-nums">{num(s.precision_at_k)}</td>
                    <td className="px-2 font-mono tabular-nums">{num(s.recall_at_k)}</td>
                    <td className="px-2 font-mono tabular-nums">{num(s.mrr)}</td>
                    <td className="px-2 font-mono tabular-nums">{num(s.faithfulness)}</td>
                    <td className="px-2 font-mono tabular-nums">{num(s.correctness)}</td>
                    <td className="px-2 font-mono tabular-nums">{pct(s.citation_coverage)}</td>
                    <td className="px-2 font-mono tabular-nums">{formatDuration(s.latency_avg_ms)}</td>
                    <td className="px-2 font-mono tabular-nums">{formatNumber(s.input_tokens + s.output_tokens + s.judge_tokens)}</td>
                    <td className="px-2 font-mono tabular-nums">{s.human_rating ? `${s.human_rating.toFixed(1)} (${s.human_rated})` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-graphite-500">
            Retrieval metrics are computed exactly against labelled documents. Answer-quality metrics come from an LLM judge’s itemised verdicts. Tokens include the judge.
          </p>
        </div>
      </Card>

      <QuestionResults results={r.results} canEdit={canEdit} onRated={() => qc.invalidateQueries({ queryKey: keys.run(wsId!, runId) })} />
    </div>
  );
}

function QuestionResults({ results, canEdit, onRated }: { results: EvalResult[]; canEdit: boolean; onRated: () => void }) {
  const grouped = useMemo(() => {
    const map = new Map<string, EvalResult[]>();
    for (const r of results) map.set(r.question, [...(map.get(r.question) ?? []), r]);
    return [...map.entries()];
  }, [results]);
  const [open, setOpen] = useState<string | null>(null);
  if (!grouped.length) return null;
  return (
    <Card className="overflow-hidden">
      <p className="eyebrow px-5 pb-2 pt-4">Per-question results</p>
      <ul className="divide-y divide-graphite-900/[0.06]">
        {grouped.map(([question, rows], i) => (
          <li key={question}>
            <button onClick={() => setOpen(open === question ? null : question)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-sand-50">
              <span className="w-5 font-mono text-xs text-graphite-400">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-sm">{question}</span>
              {MODES.map((m) => {
                const row = rows.find((x) => x.mode === m.value);
                if (!row) return null;
                const v = row.metrics.correctness ?? row.metrics.answer_relevance;
                return (
                  <span key={m.value} className="hidden w-24 items-center gap-1.5 sm:flex" title={`${m.label}: ${row.error ?? `correctness ${num(row.metrics.correctness)}, MRR ${num(row.metrics.mrr)}`}`}>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: MODE_COLOR[m.value] }} />
                    {row.error ? <span className="text-xs text-red-600">error</span> : <ScoreBar value={v ?? null} color={MODE_COLOR[m.value]} />}
                  </span>
                );
              })}
              <ChevronDown className={cn("h-4 w-4 text-graphite-400 transition-transform", open === question && "rotate-180")} />
            </button>
            {open === question && (
              <div className="grid gap-3 bg-sand-50/60 px-5 pb-5 pt-1 lg:grid-cols-3">
                {rows.map((row) => (
                  <ResultCard key={row.id} row={row} canEdit={canEdit} onRated={onRated} />
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ResultCard({ row, canEdit, onRated }: { row: EvalResult; canEdit: boolean; onRated: () => void }) {
  const { orgId, wsId } = useWorkspaceIds();
  const rate = useMutation({ mutationFn: (rating: number | null) => api.evaluation.rate(orgId!, wsId!, row.id, rating, row.human_note), onSuccess: onRated });
  const m = MODES.find((x) => x.value === row.mode)!;
  return (
    <div className="rounded-xl bg-white p-4 ring-1 ring-graphite-900/[0.06]" style={{ boxShadow: `inset 0 3px 0 ${MODE_COLOR[row.mode]}` }}>
      <p className="text-sm font-medium">{m.label}</p>
      {row.error ? (
        <p className="mt-2 text-xs text-red-600">{row.error}</p>
      ) : (
        <>
          <div className="mt-2 space-y-1">
            {METRICS.filter((x) => typeof row.metrics[x.key] === "number").map((x) => (
              <div key={x.key} className="grid grid-cols-[96px_1fr] items-center gap-2">
                <span className="text-[0.68rem] text-graphite-500">{x.label}</span>
                <ScoreBar value={row.metrics[x.key] as number} color={MODE_COLOR[row.mode]} />
              </div>
            ))}
          </div>
          <p className="mt-3 line-clamp-6 whitespace-pre-line text-xs leading-relaxed text-graphite-700">{row.answer}</p>
          <p className="mt-2 font-mono text-[0.6rem] uppercase tracking-wider text-graphite-400">
            {formatDuration(row.latency_ms)} · {formatNumber(row.input_tokens + row.output_tokens)} tokens · {row.sources.length} sources
          </p>
        </>
      )}
      <div className="mt-3 flex items-center gap-1 border-t hairline pt-2">
        <span className="mr-1 text-[0.68rem] text-graphite-500">Human rating</span>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} disabled={!canEdit || rate.isPending} onClick={() => rate.mutate(row.human_rating === n ? null : n)} aria-label={`Rate ${n}`} className="disabled:cursor-default">
            <Star className={cn("h-3.5 w-3.5", row.human_rating && n <= row.human_rating ? "fill-gold-500 text-gold-500" : "text-graphite-300")} />
          </button>
        ))}
      </div>
    </div>
  );
}
