import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { CornerDownLeft, FileText, Loader2, MessagesSquare, Search } from "lucide-react";
import { EntitySwatch } from "@/components/graph/EntityBadge";
import { NAVIGATION } from "@/components/layout/navigation";
import { useWorkspaceIds } from "@/hooks/useDocuments";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";

type Item = {
  key: string;
  group: "Ask" | "Pages" | "Documents" | "Entities";
  label: string;
  detail?: string;
  icon: ReactNode;
  to: string;
};

const PAGES = NAVIGATION.flatMap((s) => s.items);

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** True when the user is typing somewhere, so "/" should type a slash. */
function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** Opens on "/" or Ctrl/Cmd+K anywhere in the app. */
export function useCommandPaletteShortcut(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        open();
      } else if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditable(e.target)) {
        e.preventDefault();
        open();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { orgId, wsId } = useWorkspaceIds();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const q = useDebounced(query.trim(), 200);
  const searching = q.length >= 2 && Boolean(orgId && wsId);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    // Esc closes only the palette, not a drawer or dialog underneath it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const entities = useQuery({
    queryKey: ["palette", "entities", wsId, q],
    queryFn: () => api.graph.search(orgId!, wsId!, q),
    enabled: open && searching,
    staleTime: 30_000,
  });
  const documents = useQuery({
    queryKey: ["palette", "documents", wsId, q],
    queryFn: () => api.documents.list(orgId!, wsId!, { q }),
    enabled: open && searching,
    staleTime: 30_000,
  });

  const items = useMemo<Item[]>(() => {
    const text = query.trim();
    const lower = text.toLowerCase();
    const out: Item[] = [];
    if (text.length >= 2) {
      out.push({
        key: "ask",
        group: "Ask",
        label: `Ask ATLAS: “${text}”`,
        detail: "Hybrid GraphRAG answer with citations",
        icon: <MessagesSquare className="h-4 w-4" />,
        to: `/chat?ask=${encodeURIComponent(text)}&mode=hybrid`,
      });
    }
    const pages = lower ? PAGES.filter((p) => `${p.label} ${p.description ?? ""}`.toLowerCase().includes(lower)) : PAGES;
    for (const p of pages.slice(0, lower ? 4 : PAGES.length)) {
      const Icon = p.icon;
      out.push({ key: `page:${p.path}`, group: "Pages", label: p.label, detail: p.description, icon: <Icon className="h-4 w-4" />, to: p.path });
    }
    if (searching && q === text) {
      for (const d of (documents.data ?? []).slice(0, 5)) {
        out.push({
          key: `doc:${d.id}`,
          group: "Documents",
          label: d.filename,
          detail: d.status === "completed" ? `${d.file_type.toUpperCase()} · ${d.chunk_count} chunks` : d.status,
          icon: <FileText className="h-4 w-4" />,
          to: `/documents?doc=${d.id}`,
        });
      }
      for (const e of (entities.data ?? []).slice(0, 7)) {
        out.push({
          key: `entity:${e.id}`,
          group: "Entities",
          label: e.name,
          detail: `${e.type} · ${e.document_count} ${e.document_count === 1 ? "document" : "documents"}`,
          icon: <EntitySwatch type={e.type} size={10} />,
          to: `/graph?entity=${e.id}`,
        });
      }
    }
    return out;
  }, [query, q, searching, documents.data, entities.data]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    navigate(item.to);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(items[active]);
    }
  };

  const loading = searching && (entities.isFetching || documents.isFetching || q !== query.trim());
  const noMatches = searching && !loading && !items.some((i) => i.group === "Documents" || i.group === "Entities");

  let lastGroup = "";
  // Portalled to <body>: the top bar's backdrop blur would otherwise trap the
  // overlay inside the header and below drawers.
  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Search">
          <motion.div className="absolute inset-0 bg-graphite-950/40 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            className="relative w-full max-w-xl overflow-hidden rounded-2xl bg-white shadow-lift ring-1 ring-graphite-900/10"
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.16 }}
          >
            <div className="flex items-center gap-3 border-b hairline px-4">
              {loading ? <Loader2 className="h-4 w-4 animate-spin text-graphite-400" /> : <Search className="h-4 w-4 text-graphite-400" />}
              <input
                ref={inputRef}
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Search entities, documents and pages…"
                aria-label="Search entities, documents and pages"
                role="combobox"
                aria-expanded="true"
                aria-controls="palette-results"
                aria-activedescendant={items[active] ? `palette-${active}` : undefined}
                className="h-14 flex-1 bg-transparent text-[0.95rem] text-graphite-900 placeholder:text-graphite-400 outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
              />
              <kbd className="rounded border border-graphite-900/10 px-1.5 py-0.5 font-mono text-[0.65rem] text-graphite-400">Esc</kbd>
            </div>

            <div ref={listRef} id="palette-results" role="listbox" className="scrollbar-thin max-h-[52vh] overflow-y-auto p-2">
              {items.map((item, i) => {
                const header = item.group !== lastGroup ? item.group : null;
                lastGroup = item.group;
                return (
                  <div key={item.key}>
                    {header && header !== "Ask" && <p className="px-3 pb-1 pt-3 font-mono text-[0.62rem] uppercase tracking-[0.16em] text-graphite-400">{header}</p>}
                    <button
                      id={`palette-${i}`}
                      data-index={i}
                      role="option"
                      aria-selected={i === active}
                      onMouseMove={() => setActive(i)}
                      onClick={() => go(item)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                        i === active ? "bg-sand-100 text-graphite-900" : "text-graphite-700",
                      )}
                    >
                      <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-lg", item.group === "Ask" ? "bg-persimmon-500 text-white" : "bg-graphite-900/[0.05] text-graphite-600")}>
                        {item.icon}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{item.label}</span>
                        {item.detail && <span className="block truncate text-xs text-graphite-500">{item.detail}</span>}
                      </span>
                      {i === active && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-graphite-400" />}
                    </button>
                  </div>
                );
              })}
              {query.trim().length === 1 && <p className="px-3 py-3 text-xs text-graphite-500">Type at least 2 characters to search documents and entities.</p>}
              {noMatches && <p className="px-3 py-3 text-sm text-graphite-500">No documents or entities match “{query.trim()}”.</p>}
            </div>

            <div className="flex items-center gap-4 border-t hairline bg-sand-50 px-4 py-2 text-[0.7rem] text-graphite-500">
              <span><kbd className="font-mono">↑↓</kbd> navigate</span>
              <span><kbd className="font-mono">Enter</kbd> open</span>
              <span className="ml-auto">
                <kbd className="font-mono">/</kbd> or <kbd className="font-mono">Ctrl K</kbd> to search anywhere
              </span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
