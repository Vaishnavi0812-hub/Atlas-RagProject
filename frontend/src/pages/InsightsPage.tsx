import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, ArrowRight, CalendarClock, FileText, Info, Landmark, MessagesSquare, Scale, ShieldCheck, Truck } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { EntitySwatch } from "@/components/graph/EntityBadge";
import { useWorkspaceIds } from "@/hooks/useDocuments";
import { api, type Evidence2, type EntityRef, type ExpiryInfo } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/format";
import { staggerContainer } from "@/lib/motion";

type Tab = "vendors" | "contracts" | "compliance" | "financials";
const TABS: { id: Tab; label: string; icon: typeof Truck; blurb: string }[] = [
  { id: "vendors", label: "Vendor dependencies", icon: Truck, blurb: "Which vendors supply what, and which products, projects and contracts depend on them." },
  { id: "contracts", label: "Contracts", icon: Scale, blurb: "Parties, expiry dates, values and what each contract covers." },
  { id: "compliance", label: "Compliance", icon: ShieldCheck, blurb: "Policies and regulations, what they govern and who is responsible." },
  { id: "financials", label: "Financials", icon: Landmark, blurb: "Amounts as stated in the documents, with currency, period and source." },
];

const ask = (question: string) => `/chat?ask=${encodeURIComponent(question)}&mode=graph`;

function evidenceHref(e: Evidence2) {
  const p = new URLSearchParams({ doc: e.document_id, chunk: e.chunk_id, ci: String(e.chunk_index) });
  if (e.page_number) p.set("page", String(e.page_number));
  return `/documents?${p}`;
}

function EvidenceQuote({ evidence }: { evidence: Evidence2 | null }) {
  if (!evidence) return null;
  return (
    <Link to={evidenceHref(evidence)} className="group mt-2 block rounded-lg bg-sand-50 px-3 py-2 text-xs leading-relaxed text-graphite-600 ring-1 ring-graphite-900/[0.05] transition-colors hover:bg-white">
      “{evidence.text}”
      <span className="mt-1 flex items-center gap-1 font-medium text-cobalt-700">
        <FileText className="h-3 w-3" /> {evidence.filename}
        {evidence.page_number ? ` · p.${evidence.page_number}` : ""}
      </span>
    </Link>
  );
}

function Chips({ items }: { items: EntityRef[] }) {
  if (!items.length) return <span className="text-xs text-graphite-400">None recorded</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((x) => (
        <span key={x.id} className="inline-flex items-center gap-1 rounded-md bg-white px-1.5 py-0.5 text-xs text-graphite-800 ring-1 ring-graphite-900/[0.06]">
          <EntitySwatch type={x.type} size={8} /> {x.name}
        </span>
      ))}
    </span>
  );
}

function AskButton({ question, about }: { question: string; about: string }) {
  return (
    <Link to={ask(question)} aria-label={`Ask ATLAS about ${about}`} className="inline-flex items-center gap-1.5 rounded-lg bg-graphite-900 px-2.5 py-1.5 text-xs font-medium text-sand-100 transition-colors hover:bg-graphite-800">
      <MessagesSquare className="h-3.5 w-3.5" /> Ask ATLAS
    </Link>
  );
}

function ExpiryBadge({ info }: { info: ExpiryInfo }) {
  if (info.expiry_status === "unknown") return <Badge>No expiry found</Badge>;
  const tone = info.expiry_status === "expired" ? "danger" : info.expiry_status === "expiring_soon" ? "persimmon" : "success";
  const label =
    info.expiry_status === "expired"
      ? `Expired ${Math.abs(info.days_to_expiry!)}d ago`
      : `${info.expiry_status === "expiring_soon" ? "Expires" : "Active ·"} in ${info.days_to_expiry}d`;
  return <Badge tone={tone}>{label}</Badge>;
}

function Disclaimer({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-xl bg-cobalt-100/50 px-3.5 py-2.5 text-xs leading-relaxed text-cobalt-700">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {children}
    </p>
  );
}

export function InsightsPage() {
  const { workspace } = useWorkspaceIds();
  const [tab, setTab] = useState<Tab>("vendors");
  const current = TABS.find((t) => t.id === tab)!;
  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow={`Intelligence · ${workspace?.name ?? "Insights"}`}
        title="Business insights"
        description="Structured views of what your documents say about suppliers, contracts, compliance and money, read straight from the knowledge graph with the evidence behind every value."
      />
      <nav className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
        <ul className="flex min-w-max gap-1 border-b hairline">
          {TABS.map((t) => (
            <li key={t.id}>
              <button onClick={() => setTab(t.id)} className={cn("relative flex items-center gap-2 px-3.5 pb-3 pt-1 text-sm", tab === t.id ? "text-graphite-900" : "text-graphite-500 hover:text-graphite-800")}>
                <t.icon className={cn("h-4 w-4", tab === t.id && "text-persimmon-600")} />
                {t.label}
                {tab === t.id && <motion.span layoutId="insight-tab" className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-persimmon-500" />}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <p className="text-sm text-graphite-600">{current.blurb}</p>
      <AnimatePresence mode="wait">
        <motion.div key={tab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
          {tab === "vendors" && <Vendors />}
          {tab === "contracts" && <Contracts />}
          {tab === "compliance" && <Compliance />}
          {tab === "financials" && <Financials />}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function useInsight<T>(name: Tab, fetcher: (org: string, ws: string) => Promise<T>) {
  const { orgId, wsId } = useWorkspaceIds();
  return useQuery({ queryKey: ["workspace", wsId ?? "none", "insights", name], queryFn: () => fetcher(orgId!, wsId!), enabled: !!orgId && !!wsId });
}

function Loading() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {[0, 1].map((i) => (
        <Skeleton key={i} className="h-48 rounded-2xl" />
      ))}
    </div>
  );
}

function Empty({ what }: { what: string }) {
  return <EmptyState icon={Info} title={`No ${what} found yet`} description="These views fill in as documents mentioning them are processed into the knowledge graph." action={<Link to="/documents" className="text-sm font-medium text-cobalt-700">Go to documents</Link>} />;
}

function Vendors() {
  const { data, isLoading } = useInsight("vendors", api.insights.vendors);
  if (isLoading) return <Loading />;
  if (!data?.length) return <Empty what="supplier relationships" />;
  return (
    <motion.div variants={staggerContainer} initial="initial" animate="animate" className="grid gap-4 xl:grid-cols-2">
      {data.map((v) => (
        <Card key={v.id} className="p-5">
          <div className="flex items-start gap-3">
            <EntitySwatch type={v.type} size={14} />
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-xl leading-tight">{v.name}</h3>
              <p className="mt-1 text-xs text-graphite-500">
                {v.items.length} supplied item{v.items.length === 1 ? "" : "s"} · {v.projects.length} dependent project{v.projects.length === 1 ? "" : "s"}
              </p>
            </div>
            {v.single_source_items > 0 && (
              <Badge tone="persimmon">
                <AlertTriangle className="h-3 w-3" /> {v.single_source_items} single-source
              </Badge>
            )}
          </div>
          <ul className="mt-4 space-y-3">
            {v.items.map((i) => (
              <li key={i.id} className="rounded-xl bg-white/70 p-3 ring-1 ring-graphite-900/[0.06]">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-mono text-[0.6rem] uppercase text-graphite-500">{i.relation.join(" / ").toLowerCase()}</span>
                  <span className="inline-flex items-center gap-1 font-medium"><EntitySwatch type={i.type} size={9} /> {i.name}</span>
                  {i.single_source && <Badge tone="persimmon">Sole supplier</Badge>}
                </div>
                {(i.products.length > 0 || i.projects.length > 0) && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-graphite-600">
                    {i.products.length > 0 && <><span>used in</span><Chips items={i.products} /></>}
                    {i.projects.length > 0 && <><ArrowRight className="h-3 w-3" /><span>projects</span><Chips items={i.projects} /></>}
                  </div>
                )}
                <EvidenceQuote evidence={i.evidence} />
              </li>
            ))}
          </ul>
          {v.contracts.length > 0 && (
            <div className="mt-4">
              <p className="eyebrow mb-2">Contracts on dependent projects</p>
              <ul className="space-y-1.5">
                {v.contracts.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <EntitySwatch type="Contract" size={9} /> <span className="font-medium">{c.name}</span>
                    <span className="text-xs text-graphite-500">via {c.via_project}</span>
                    <ExpiryBadge info={c} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-4 flex justify-end">
            <AskButton about={v.name} question={`Which projects could be affected if ${v.name} fails to deliver, and do any have contracts expiring soon?`} />
          </div>
        </Card>
      ))}
    </motion.div>
  );
}

function Contracts() {
  const { data, isLoading } = useInsight("contracts", api.insights.contracts);
  if (isLoading) return <Loading />;
  if (!data?.contracts.length) return <Empty what="contracts" />;
  return (
    <div className="space-y-4">
      <Disclaimer>Summaries of what the documents state, not legal advice. “Expiring soon” means within {data.expiring_soon_days} days.</Disclaimer>
      <motion.div variants={staggerContainer} initial="initial" animate="animate" className="grid gap-4 xl:grid-cols-2">
        {data.contracts.map((c) => (
          <Card key={c.id} className="p-5">
            <div className="flex items-start gap-3">
              <EntitySwatch type="Contract" size={14} />
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-xl leading-tight">{c.name}</h3>
                {c.description && <p className="mt-1 text-sm text-graphite-600">{c.description}</p>}
              </div>
              <ExpiryBadge info={c} />
            </div>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="eyebrow mb-1">Expiry</dt>
                <dd className="flex items-center gap-1.5 font-medium">
                  <CalendarClock className="h-4 w-4 text-graphite-400" /> {c.expiry_date ? formatDate(c.expiry_date) : "Not stated"}
                </dd>
              </div>
              <div>
                <dt className="eyebrow mb-1">Value</dt>
                <dd className="font-medium">{c.values.length ? c.values.map((v) => v.name).join(", ") : "Not stated"}</dd>
              </div>
              <div>
                <dt className="eyebrow mb-1">Parties</dt>
                <dd><Chips items={c.parties} /></dd>
              </div>
              <div>
                <dt className="eyebrow mb-1">Covers</dt>
                <dd><Chips items={c.covers} /></dd>
              </div>
            </dl>
            <EvidenceQuote evidence={c.expiry_evidence ?? c.value_evidence} />
            <div className="mt-4 flex justify-end">
              <AskButton about={c.name} question={`Summarise ${c.name}: parties, obligations, renewal terms, penalties and expiry.`} />
            </div>
          </Card>
        ))}
      </motion.div>
    </div>
  );
}

function Compliance() {
  const { data, isLoading } = useInsight("compliance", api.insights.compliance);
  if (isLoading) return <Loading />;
  if (!data?.length) return <Empty what="policies or regulations" />;
  return (
    <div className="space-y-4">
      <Disclaimer>Shows how documents reference each policy or regulation. It does not assess legal compliance.</Disclaimer>
      <Card className="overflow-hidden">
        <ul className="divide-y divide-graphite-900/[0.06]">
          {data.map((g) => (
            <li key={g.id} className="grid gap-3 p-5 lg:grid-cols-[1fr_1.3fr_auto]">
              <div>
                <p className="flex items-center gap-2 font-medium"><EntitySwatch type={g.type} size={10} /> {g.name}</p>
                <p className="mt-1 text-xs text-graphite-500">{g.type} · in {g.documents.map((d) => d.filename).join(", ") || "—"}</p>
                {g.description && <p className="mt-2 text-sm text-graphite-600">{g.description}</p>}
              </div>
              <div className="space-y-2 text-xs">
                <p className="flex flex-wrap items-center gap-1.5"><span className="w-20 text-graphite-500">Governs</span><Chips items={g.governs} /></p>
                <p className="flex flex-wrap items-center gap-1.5"><span className="w-20 text-graphite-500">Responsible</span><Chips items={g.responsible} /></p>
                {g.related.length > 0 && <p className="flex flex-wrap items-center gap-1.5"><span className="w-20 text-graphite-500">Related</span><Chips items={g.related.slice(0, 6)} /></p>}
                <EvidenceQuote evidence={g.evidence} />
              </div>
              <div><AskButton about={g.name} question={`What does ${g.name} require, which contracts, products or projects does it apply to, and who is responsible?`} /></div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function Financials() {
  const { data, isLoading } = useInsight("financials", api.insights.financials);
  if (isLoading) return <Loading />;
  if (!data?.length) return <Empty what="financial figures" />;
  return (
    <div className="space-y-4">
      <Disclaimer>Figures are shown exactly as stated, without conversion, totals or projections. Not financial advice.</Disclaimer>
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead>
            <tr className="border-b hairline text-left font-mono text-[0.6rem] uppercase tracking-wider text-graphite-500">
              <th className="px-5 py-3 font-medium">Figure</th>
              <th className="px-2 font-medium">Currency</th>
              <th className="px-2 font-medium">Period / unit</th>
              <th className="px-2 font-medium">Applies to</th>
              <th className="px-2 font-medium">Source</th>
            </tr>
          </thead>
          <tbody>
            {data.map((f) => (
              <tr key={f.id} className="border-b border-graphite-900/[0.05] align-top">
                <td className="px-5 py-3">
                  <p className="font-mono font-medium tabular-nums">{f.name}</p>
                  {f.description && <p className="mt-0.5 max-w-xs text-xs text-graphite-500">{f.description}</p>}
                </td>
                <td className="px-2 py-3">{f.currency ?? "—"}</td>
                <td className="px-2 py-3">{f.period ?? f.unit ?? "—"}</td>
                <td className="px-2 py-3"><Chips items={f.subjects} /></td>
                <td className="px-2 py-3">
                  {f.evidence ? (
                    <Link to={evidenceHref(f.evidence)} className="text-xs font-medium text-cobalt-700 hover:text-cobalt-500" title={f.evidence.text}>
                      {f.evidence.filename}
                      {f.evidence.page_number ? ` · p.${f.evidence.page_number}` : ""}
                    </Link>
                  ) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
