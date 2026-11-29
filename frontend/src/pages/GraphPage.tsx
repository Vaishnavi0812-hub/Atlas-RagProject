import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  ChevronDown,
  Filter,
  Layers,
  Maximize2,
  Minus,
  Network,
  Plus,
  RotateCcw,
  Route,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";
import { GraphCanvas, type GraphCanvasHandle } from "@/components/graph/GraphCanvas";
import { EntityPanel, PanelHint, RelationshipPanel } from "@/components/graph/DetailPanels";
import { EntitySearch } from "@/components/graph/EntitySearch";
import { EntitySwatch } from "@/components/graph/EntityBadge";
import { relationLabel, styleFor } from "@/components/graph/entityStyles";
import { graphKeys, useGraphOverview, useGraphStats } from "@/hooks/useGraph";
import { useWorkspaceIds } from "@/hooks/useDocuments";
import { api, type EntityRef, type GraphNode, type GraphPath } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/cn";
import { ease } from "@/lib/motion";

const OVERVIEW_LIMIT = 80;

export function GraphPage() {
  const { orgId, wsId, workspace } = useWorkspaceIds();
  const qc = useQueryClient();
  const toast = useToast();
  const stats = useGraphStats();
  const overview = useGraphOverview(OVERVIEW_LIMIT);
  const canvas = useRef<GraphCanvasHandle>(null);

  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [expanding, setExpanding] = useState<string | null>(null);
  const [hiddenTypes, setHiddenTypes] = useState<Set<string>>(new Set());
  const [hiddenRelations, setHiddenRelations] = useState<Set<string>>(new Set());
  const [showFilters, setShowFilters] = useState(false);
  const [showLegend, setShowLegend] = useState(true);
  const [pathMode, setPathMode] = useState(false);
  const [pathFrom, setPathFrom] = useState<EntityRef | null>(null);
  const [pathTo, setPathTo] = useState<EntityRef | null>(null);
  const [paths, setPaths] = useState<GraphPath[] | null>(null);
  const [activePath, setActivePath] = useState(0);
  const [findingPath, setFindingPath] = useState(false);
  const [loadedCount, setLoadedCount] = useState({ nodes: 0, edges: 0 });

  const refreshCount = () => canvas.current && setLoadedCount(canvas.current.size());

  // Initial view: the most connected entities, not the whole graph.
  useEffect(() => {
    if (overview.data && canvas.current) {
      canvas.current.setData(overview.data);
      refreshCount();
    }
  }, [overview.data]);

  useEffect(() => {
    canvas.current?.setHidden(hiddenTypes, hiddenRelations);
  }, [hiddenTypes, hiddenRelations, loadedCount]);

  const expand = useCallback(
    async (id: string, focus = true) => {
      if (!orgId || !wsId) return;
      setExpanding(id);
      try {
        const data = await api.graph.neighborhood(orgId, wsId, id);
        const added = canvas.current?.merge(data, id) ?? 0;
        refreshCount();
        if (focus) {
          setSelectedEdge(null);
          setSelectedNode(id);
          window.setTimeout(() => canvas.current?.focusNeighborhood(id), 650);
        }
        if (added === 0 && focus) toast({ title: "All neighbours are already shown", tone: "info" });
      } catch (e) {
        toast({ title: "Couldn’t expand this entity", description: (e as Error).message, tone: "error" });
      } finally {
        setExpanding(null);
      }
    },
    [orgId, wsId, toast],
  );

  const selectEntity = useCallback(
    async (ref: EntityRef | GraphNode) => {
      setPaths(null);
      if (!canvas.current?.has(ref.id)) await expand(ref.id, false);
      setSelectedEdge(null);
      setSelectedNode(ref.id);
      canvas.current?.focusNeighborhood(ref.id);
      canvas.current?.center(ref.id);
    },
    [expand],
  );

  // Deep link from search and elsewhere: /graph?entity=<id> opens that entity.
  const [params, setParams] = useSearchParams();
  const linkedEntity = params.get("entity");
  useEffect(() => {
    if (!linkedEntity || !overview.data || !canvas.current) return;
    void selectEntity({ id: linkedEntity } as EntityRef);
    setParams((p) => {
      p.delete("entity");
      return p;
    }, { replace: true });
  }, [linkedEntity, overview.data, selectEntity, setParams]);

  const onSelectNode = useCallback((id: string | null) => {
    setSelectedEdge(null);
    setSelectedNode(id);
    setPaths(null);
    if (id) canvas.current?.focusNeighborhood(id);
    else canvas.current?.clearHighlight();
  }, []);

  const onSelectEdge = useCallback((id: string | null) => {
    setSelectedNode(null);
    setSelectedEdge(id);
    if (!id) canvas.current?.clearHighlight();
  }, []);

  const reset = () => {
    setSelectedNode(null);
    setSelectedEdge(null);
    setPaths(null);
    setHiddenTypes(new Set());
    setHiddenRelations(new Set());
    if (wsId) qc.invalidateQueries({ queryKey: graphKeys.all(wsId) });
    if (overview.data) {
      canvas.current?.setData(overview.data);
      refreshCount();
    }
  };

  const showPath = (path: GraphPath, index: number) => {
    setActivePath(index);
    canvas.current?.merge({ nodes: path.nodes, edges: path.edges, truncated: false });
    refreshCount();
    window.setTimeout(
      () => canvas.current?.highlightPath(path.nodes.map((n) => n.id), path.edges.map((e) => e.id)),
      350,
    );
  };

  const findPath = async () => {
    if (!orgId || !wsId || !pathFrom || !pathTo) return;
    setFindingPath(true);
    setSelectedNode(null);
    setSelectedEdge(null);
    try {
      const result = await api.graph.paths(orgId, wsId, pathFrom.id, pathTo.id);
      setPaths(result.paths);
      if (result.paths[0]) showPath(result.paths[0], 0);
    } catch (e) {
      toast({ title: "Path search failed", description: (e as Error).message, tone: "error" });
    } finally {
      setFindingPath(false);
    }
  };

  const toggle = (set: Set<string>, value: string, update: (s: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    update(next);
  };

  const entityTypes = useMemo(() => Object.entries(stats.data?.entity_types ?? {}), [stats.data]);
  const relationTypes = useMemo(() => Object.entries(stats.data?.relationship_types ?? {}), [stats.data]);
  const empty = stats.data && stats.data.entities === 0;
  const filtersActive = hiddenTypes.size + hiddenRelations.size;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-5 border-b hairline pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl">
          <p className="eyebrow">Workspace · {workspace?.name ?? "Knowledge Graph"}</p>
          <motion.h1
            className="mt-3 text-display-lg md:text-[3rem] md:leading-[1.05]"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease }}
          >
            Knowledge graph
          </motion.h1>
          <p className="mt-3 text-[0.95rem] leading-relaxed text-graphite-600">
            Entities and relationships extracted from your documents. Every node and edge links back to the
            passages that support it.
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-xl bg-graphite-900/10 text-center">
          {[
            ["Entities", stats.data?.entities],
            ["Relationships", stats.data?.relationships],
            ["Possible dups", stats.data?.possible_duplicates],
          ].map(([label, value]) => (
            <div key={label as string} className="bg-sand-50 px-5 py-3">
              <dd className="font-display text-2xl tabular-nums">
                {value === undefined ? <Skeleton className="mx-auto h-7 w-10" /> : formatNumber(value as number)}
              </dd>
              <dt className="font-mono text-[0.58rem] uppercase tracking-wider text-graphite-500">{label}</dt>
            </div>
          ))}
        </dl>
      </header>

      {empty ? (
        <EmptyState
          icon={Network}
          title="The graph is empty"
          description="Entities and relationships appear here once documents in this workspace have been processed."
          action={
            <Link to="/documents">
              <Button>Go to documents</Button>
            </Link>
          }
        />
      ) : (
        <Card className="relative h-[calc(100vh-17rem)] min-h-[520px] overflow-hidden bg-[radial-gradient(rgba(32,33,36,0.07)_1px,transparent_1px)] [background-size:22px_22px]">
          {(overview.isLoading || stats.isLoading) && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-sand-50/60">
              <div className="flex items-center gap-3 rounded-xl bg-white px-4 py-3 text-sm shadow-card">
                <span className="h-2 w-2 animate-ping rounded-full bg-persimmon-500" /> Loading graph…
              </div>
            </div>
          )}

          <GraphCanvas ref={canvas} onSelectNode={onSelectNode} onSelectEdge={onSelectEdge} onExpand={(id) => expand(id)} />

          {/* Top-left: search, filters, path finder */}
          <div className="absolute left-3 top-3 z-20 flex w-[calc(100%-1.5rem)] flex-col gap-2 sm:w-80">
            <div className="flex gap-2">
              <EntitySearch onPick={selectEntity} className="flex-1" placeholder="Search entities…" />
              <button
                onClick={() => setShowFilters((s) => !s)}
                className={cn(
                  "relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg shadow-inset transition-colors",
                  showFilters ? "bg-graphite-900 text-sand-100" : "bg-white text-graphite-600 hover:text-graphite-900",
                )}
                aria-label="Filters"
                aria-expanded={showFilters}
              >
                <Filter className="h-4 w-4" />
                {filtersActive > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-persimmon-500 px-1 text-[0.6rem] font-semibold text-white">
                    {filtersActive}
                  </span>
                )}
              </button>
              <button
                onClick={() => {
                  setPathMode((m) => !m);
                  setPaths(null);
                }}
                className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg shadow-inset transition-colors",
                  pathMode ? "bg-graphite-900 text-sand-100" : "bg-white text-graphite-600 hover:text-graphite-900",
                )}
                aria-label="Find a path between entities"
                aria-expanded={pathMode}
              >
                <Route className="h-4 w-4" />
              </button>
            </div>

            <AnimatePresence>
              {showFilters && (
                <motion.div
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  className="scrollbar-thin max-h-[55vh] overflow-y-auto rounded-xl bg-sand-50/95 p-3 shadow-lift ring-1 ring-graphite-900/10 backdrop-blur"
                >
                  <FilterGroup
                    title="Entity types"
                    items={entityTypes}
                    hidden={hiddenTypes}
                    onToggle={(t) => toggle(hiddenTypes, t, setHiddenTypes)}
                    render={(t) => (
                      <>
                        <EntitySwatch type={t} size={9} /> {styleFor(t).label}
                      </>
                    )}
                  />
                  <FilterGroup
                    title="Relationships"
                    items={relationTypes}
                    hidden={hiddenRelations}
                    onToggle={(t) => toggle(hiddenRelations, t, setHiddenRelations)}
                    render={(t) => <>{relationLabel(t)}</>}
                  />
                </motion.div>
              )}
            </AnimatePresence>

            <AnimatePresence>
              {pathMode && (
                <motion.div
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  className="rounded-xl bg-sand-50/95 p-3 shadow-lift ring-1 ring-graphite-900/10 backdrop-blur"
                >
                  <p className="eyebrow mb-2">Find connecting paths</p>
                  <div className="space-y-2">
                    <EntitySearch value={pathFrom as GraphNode | null} onPick={setPathFrom} onClear={() => setPathFrom(null)} placeholder="From entity…" />
                    <EntitySearch value={pathTo as GraphNode | null} onPick={setPathTo} onClear={() => setPathTo(null)} placeholder="To entity…" />
                    <Button size="sm" className="w-full" disabled={!pathFrom || !pathTo} loading={findingPath} onClick={findPath}>
                      Find paths
                    </Button>
                  </div>
                  {paths && (
                    <div className="mt-3 border-t hairline pt-3">
                      {paths.length === 0 ? (
                        <p className="text-xs text-graphite-500">No connection within 5 hops. The documents may not link these entities.</p>
                      ) : (
                        <ul className="space-y-1.5">
                          {paths.map((p, i) => (
                            <li key={i}>
                              <button
                                onClick={() => showPath(p, i)}
                                className={cn(
                                  "w-full rounded-lg p-2 text-left text-xs transition-colors",
                                  i === activePath ? "bg-cobalt-100 ring-1 ring-cobalt-300" : "bg-white hover:bg-sand-100",
                                )}
                              >
                                <span className="font-mono text-[0.6rem] uppercase tracking-wider text-graphite-500">
                                  {p.length} hop{p.length === 1 ? "" : "s"}
                                </span>
                                <span className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 leading-snug">
                                  {p.nodes.map((n, j) => (
                                    <span key={n.id} className="inline-flex items-center gap-1">
                                      {j > 0 && (
                                        <span className="text-[0.6rem] text-cobalt-700">
                                          <ArrowRight className="inline h-2.5 w-2.5" /> {relationLabel(p.edges[j - 1].type)} <ArrowRight className="inline h-2.5 w-2.5" />
                                        </span>
                                      )}
                                      <span className="font-medium text-graphite-900">{n.name}</span>
                                    </span>
                                  ))}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Zoom & view controls */}
          <div className={cn("absolute z-10 flex flex-col overflow-hidden rounded-xl bg-white shadow-card ring-1 ring-graphite-900/10", "bottom-3 right-3 md:top-3 md:bottom-auto", (selectedNode || selectedEdge) && "md:right-[410px]")}>
            {[
              { icon: Plus, label: "Zoom in", onClick: () => canvas.current?.zoom(1.3) },
              { icon: Minus, label: "Zoom out", onClick: () => canvas.current?.zoom(1 / 1.3) },
              { icon: Maximize2, label: "Fit to screen", onClick: () => canvas.current?.fit() },
              { icon: RotateCcw, label: "Reset graph", onClick: reset },
            ].map(({ icon: Icon, label, onClick }) => (
              <button key={label} onClick={onClick} title={label} aria-label={label} className="flex h-9 w-9 items-center justify-center border-b border-graphite-900/[0.06] text-graphite-600 transition-colors last:border-0 hover:bg-sand-100 hover:text-graphite-900">
                <Icon className="h-4 w-4" />
              </button>
            ))}
          </div>

          {/* Legend */}
          <div className="absolute bottom-3 left-3 z-10 hidden max-w-[260px] sm:block">
            <div className="rounded-xl bg-sand-50/95 shadow-card ring-1 ring-graphite-900/10 backdrop-blur">
              <button onClick={() => setShowLegend((s) => !s)} className="flex w-full items-center justify-between gap-3 px-3 py-2">
                <span className="eyebrow flex items-center gap-1.5">
                  <Layers className="h-3 w-3" /> Legend
                </span>
                <ChevronDown className={cn("h-3.5 w-3.5 text-graphite-400 transition-transform", !showLegend && "-rotate-90")} />
              </button>
              <AnimatePresence initial={false}>
                {showLegend && (
                  <motion.ul initial={{ height: 0 }} animate={{ height: "auto" }} exit={{ height: 0 }} className="grid grid-cols-2 gap-x-3 gap-y-1 overflow-hidden px-3 pb-3">
                    {entityTypes.map(([t, n]) => (
                      <li key={t} className="flex items-center gap-1.5 text-[0.7rem] text-graphite-700">
                        <EntitySwatch type={t} size={10} />
                        <span className="truncate">{styleFor(t).label}</span>
                        <span className="ml-auto font-mono text-[0.6rem] text-graphite-400">{n}</span>
                      </li>
                    ))}
                  </motion.ul>
                )}
              </AnimatePresence>
            </div>
            <p className="mt-1.5 px-1 font-mono text-[0.6rem] uppercase tracking-wider text-graphite-500">
              Showing {loadedCount.nodes} of {stats.data?.entities ?? "—"} entities
              {overview.data?.truncated ? " · expand nodes to explore further" : ""}
              {overview.data?.unconnected ? ` · ${overview.data.unconnected} unconnected (searchable)` : ""}
            </p>
          </div>

          {!selectedNode && !selectedEdge && <PanelHint className="md:right-16" />}

          <AnimatePresence mode="wait">
            {selectedNode && (
              <EntityPanel
                key={`n-${selectedNode}`}
                id={selectedNode}
                expanding={expanding === selectedNode}
                onClose={() => onSelectNode(null)}
                onExpand={(id) => expand(id)}
                onSelectEntity={selectEntity}
                onSelectEdge={(id) => onSelectEdge(id)}
                onPathFrom={(ref) => {
                  setPathMode(true);
                  setPathFrom(ref);
                  setPathTo(null);
                  setPaths(null);
                }}
              />
            )}
            {selectedEdge && (
              <RelationshipPanel key={`e-${selectedEdge}`} id={selectedEdge} onClose={() => onSelectEdge(null)} onSelectEntity={selectEntity} />
            )}
          </AnimatePresence>

          {filtersActive > 0 && (
            <button
              onClick={() => {
                setHiddenTypes(new Set());
                setHiddenRelations(new Set());
              }}
              className="absolute left-1/2 top-3 z-10 hidden -translate-x-1/2 items-center gap-1.5 rounded-full bg-graphite-900 px-3 py-1.5 text-xs text-sand-100 shadow-lift md:flex"
            >
              {filtersActive} filter{filtersActive === 1 ? "" : "s"} active <X className="h-3 w-3" />
            </button>
          )}
        </Card>
      )}
    </div>
  );
}

function FilterGroup({
  title,
  items,
  hidden,
  onToggle,
  render,
}: {
  title: string;
  items: [string, number][];
  hidden: Set<string>;
  onToggle: (value: string) => void;
  render: (value: string) => React.ReactNode;
}) {
  if (!items.length) return null;
  return (
    <div className="mb-3 last:mb-0">
      <p className="eyebrow mb-1.5">{title}</p>
      <div className="flex flex-wrap gap-1.5">
        {items.map(([value, count]) => {
          const off = hidden.has(value);
          return (
            <button
              key={value}
              onClick={() => onToggle(value)}
              aria-pressed={!off}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.72rem] transition-all",
                off ? "bg-transparent text-graphite-400 line-through ring-1 ring-graphite-900/10" : "bg-white text-graphite-800 shadow-card ring-1 ring-graphite-900/[0.06]",
              )}
            >
              {render(value)}
              <span className="font-mono text-[0.6rem] text-graphite-400">{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
