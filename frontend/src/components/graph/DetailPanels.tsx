import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowRight, Expand, FileText, GitFork, Route, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useEntity, useRelationship } from "@/hooks/useGraph";
import type { EntityRef, EntityRelation } from "@/lib/api";
import { cn } from "@/lib/cn";
import { EntitySwatch, EntityTypeBadge } from "./EntityBadge";
import { EvidenceList } from "./EvidenceList";
import { relationLabel } from "./entityStyles";

function PanelShell({ children, onClose, title }: { children: ReactNode; onClose: () => void; title: string }) {
  return (
    <motion.aside
      key={title}
      initial={{ opacity: 0, x: 24 }}
      animate={{ opacity: 1, x: 0, transition: { duration: 0.3, ease: [0.22, 1, 0.36, 1] } }}
      exit={{ opacity: 0, x: 24, transition: { duration: 0.15 } }}
      className="absolute inset-x-2 bottom-2 z-20 flex max-h-[62%] flex-col overflow-hidden rounded-2xl bg-sand-50/95 shadow-lift ring-1 ring-graphite-900/10 backdrop-blur md:inset-x-auto md:bottom-3 md:right-3 md:top-3 md:max-h-none md:w-[390px]"
      aria-label={title}
    >
      <button
        onClick={onClose}
        className="absolute right-3 top-3 z-10 rounded-lg p-1.5 text-graphite-400 transition-colors hover:bg-graphite-900/5 hover:text-graphite-800"
        aria-label="Close panel"
      >
        <X className="h-4 w-4" />
      </button>
      <div className="scrollbar-thin flex-1 overflow-y-auto p-5">{children}</div>
    </motion.aside>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="eyebrow mb-2.5 flex items-center gap-2">
        {title}
        {count !== undefined && <span className="rounded bg-graphite-900/5 px-1.5 text-graphite-500">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

function RelationRow({ rel, onSelectEntity, onSelectEdge }: { rel: EntityRelation; onSelectEntity: (r: EntityRef) => void; onSelectEdge: (id: string) => void }) {
  return (
    <li className="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-white">
      <button onClick={() => onSelectEdge(rel.id)} className="shrink-0 font-mono text-[0.62rem] uppercase tracking-wider text-graphite-500 hover:text-persimmon-600" title="View evidence">
        {rel.direction === "out" ? relationLabel(rel.type) : `← ${relationLabel(rel.type)}`}
      </button>
      <button onClick={() => onSelectEntity(rel.other)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
        <EntitySwatch type={rel.other.type} size={9} />
        <span className="truncate font-medium text-graphite-800 group-hover:text-graphite-950">{rel.other.name}</span>
      </button>
      {rel.evidence_count > 1 && (
        <span className="font-mono text-[0.6rem] text-graphite-400" title={`${rel.evidence_count} supporting passages`}>
          ×{rel.evidence_count}
        </span>
      )}
    </li>
  );
}

export function EntityPanel({
  id,
  onClose,
  onExpand,
  onSelectEntity,
  onSelectEdge,
  onPathFrom,
  expanding,
}: {
  id: string;
  onClose: () => void;
  onExpand: (id: string) => void;
  onSelectEntity: (ref: EntityRef) => void;
  onSelectEdge: (id: string) => void;
  onPathFrom: (ref: EntityRef) => void;
  expanding: boolean;
}) {
  const { data, isLoading, isError } = useEntity(id);
  const [showAllMentions, setShowAllMentions] = useState(false);

  return (
    <PanelShell onClose={onClose} title="Entity details">
      {isLoading || !data ? (
        isError ? (
          <p className="text-sm text-red-600">This entity no longer exists. It may have been removed with its source document.</p>
        ) : (
          <div className="space-y-3">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-7 w-3/4" />
            <Skeleton className="h-20 w-full" />
          </div>
        )
      ) : (
        <>
          <EntityTypeBadge type={data.type} />
          <h2 className="mt-2 pr-8 font-display text-2xl leading-tight">{data.name}</h2>
          {data.aliases.length > 0 && (
            <p className="mt-1 text-xs text-graphite-500">Also: {data.aliases.slice(0, 6).join(" · ")}</p>
          )}
          {data.description && <p className="mt-3 text-sm leading-relaxed text-graphite-700">{data.description}</p>}

          <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
            {[
              ["Mentions", data.mention_count],
              ["Documents", data.document_count],
              ["Connections", data.incoming.length + data.outgoing.length],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-white/80 px-2 py-2 ring-1 ring-graphite-900/[0.06]">
                <dd className="font-display text-xl tabular-nums">{value}</dd>
                <dt className="font-mono text-[0.58rem] uppercase tracking-wider text-graphite-500">{label}</dt>
              </div>
            ))}
          </dl>

          {Object.keys(data.properties).length > 0 && (
            <dl className="mt-3 space-y-1 rounded-lg bg-white/80 p-3 text-xs ring-1 ring-graphite-900/[0.06]">
              {Object.entries(data.properties).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="font-mono uppercase tracking-wider text-graphite-500">{k.replace(/_/g, " ")}</dt>
                  <dd className="text-right font-medium">{v}</dd>
                </div>
              ))}
            </dl>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="dark" icon={<Expand className="h-3.5 w-3.5" />} loading={expanding} onClick={() => onExpand(data.id)}>
              Expand neighbours
            </Button>
            <Button size="sm" variant="secondary" icon={<Route className="h-3.5 w-3.5" />} onClick={() => onPathFrom(data)}>
              Find path from here
            </Button>
          </div>

          {data.outgoing.length > 0 && (
            <Section title="Outgoing" count={data.outgoing.length}>
              <ul className="-mx-2">
                {data.outgoing.map((r) => (
                  <RelationRow key={r.id} rel={r} onSelectEntity={onSelectEntity} onSelectEdge={onSelectEdge} />
                ))}
              </ul>
            </Section>
          )}
          {data.incoming.length > 0 && (
            <Section title="Incoming" count={data.incoming.length}>
              <ul className="-mx-2">
                {data.incoming.map((r) => (
                  <RelationRow key={r.id} rel={r} onSelectEntity={onSelectEntity} onSelectEdge={onSelectEdge} />
                ))}
              </ul>
            </Section>
          )}

          <Section title="Source documents" count={data.documents.length}>
            <ul className="space-y-1">
              {data.documents.map((d) => (
                <li key={d.id}>
                  <Link to={`/documents?doc=${d.id}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-white">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-graphite-400" />
                    <span className="min-w-0 flex-1 truncate">{d.filename}</span>
                    <span className="font-mono text-[0.6rem] text-graphite-400">{d.mention_count}×</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Supporting text" count={data.mentions.length}>
            <EvidenceList items={showAllMentions ? data.mentions : data.mentions.slice(0, 3)} />
            {data.mentions.length > 3 && (
              <button onClick={() => setShowAllMentions((s) => !s)} className="mt-2 text-xs font-medium text-cobalt-700 hover:text-cobalt-500">
                {showAllMentions ? "Show fewer" : `Show all ${data.mentions.length}`}
              </button>
            )}
          </Section>

          {data.possible_duplicates.length > 0 && (
            <Section title="Possible duplicates" count={data.possible_duplicates.length}>
              <p className="mb-2 text-xs leading-relaxed text-graphite-500">
                Similar names that weren’t merged because the evidence wasn’t strong enough.
              </p>
              <ul className="-mx-2">
                {data.possible_duplicates.map((d) => (
                  <li key={d.id}>
                    <button onClick={() => onSelectEntity(d)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-white">
                      <GitFork className="h-3.5 w-3.5 text-gold-700" />
                      <span className="min-w-0 flex-1 truncate">{d.name}</span>
                      <span className="font-mono text-[0.6rem] text-graphite-400">{Math.round(d.score * 100)}%</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
    </PanelShell>
  );
}

export function RelationshipPanel({
  id,
  onClose,
  onSelectEntity,
}: {
  id: string;
  onClose: () => void;
  onSelectEntity: (ref: EntityRef) => void;
}) {
  const { data, isLoading, isError } = useRelationship(id);
  return (
    <PanelShell onClose={onClose} title="Relationship evidence">
      {isLoading || !data ? (
        isError ? (
          <p className="text-sm text-red-600">This relationship no longer exists.</p>
        ) : (
          <Skeleton className="h-40 w-full" />
        )
      ) : (
        <>
          <p className="eyebrow">Relationship</p>
          <div className="mt-3 space-y-2">
            {[data.source_entity, null, data.target_entity].map((ref, i) =>
              ref ? (
                <button
                  key={ref.id}
                  onClick={() => onSelectEntity(ref)}
                  className="flex w-full items-center gap-2.5 rounded-xl bg-white/80 px-3 py-2.5 text-left ring-1 ring-graphite-900/[0.06] transition-colors hover:bg-white"
                >
                  <EntitySwatch type={ref.type} size={12} />
                  <span className="min-w-0 flex-1 truncate font-medium">{ref.name}</span>
                </button>
              ) : (
                <div key={`rel-${i}`} className="flex items-center gap-2 pl-3 font-mono text-[0.7rem] uppercase tracking-wider text-persimmon-600">
                  <ArrowRight className="h-3.5 w-3.5 rotate-90" /> {relationLabel(data.type)}
                </div>
              ),
            )}
          </div>
          {data.description && <p className="mt-4 text-sm leading-relaxed text-graphite-700">{data.description}</p>}
          <div className="mt-3 flex gap-4 font-mono text-[0.62rem] uppercase tracking-wider text-graphite-500">
            <span>Confidence {Math.round((data.confidence ?? 0) * 100)}%</span>
            <span>
              {data.evidence_count} passage{data.evidence_count === 1 ? "" : "s"} · {data.document_count} doc
              {data.document_count === 1 ? "" : "s"}
            </span>
          </div>
          <Section title="Evidence" count={data.evidence.length}>
            <EvidenceList items={data.evidence} />
          </Section>
        </>
      )}
    </PanelShell>
  );
}

export function PanelHint({ className }: { className?: string }) {
  return (
    <div className={cn("pointer-events-none absolute bottom-3 right-3 hidden rounded-xl bg-sand-50/90 px-3 py-2 text-xs text-graphite-500 ring-1 ring-graphite-900/10 backdrop-blur md:block", className)}>
      Click a node or edge for details · double-click to expand
    </div>
  );
}
