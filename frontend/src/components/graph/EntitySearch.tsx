import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Search, X } from "lucide-react";
import { useEntitySearch } from "@/hooks/useGraph";
import type { GraphNode } from "@/lib/api";
import { cn } from "@/lib/cn";
import { EntitySwatch } from "./EntityBadge";
import { styleFor } from "./entityStyles";

/** Typeahead over entity names and aliases (server-side, workspace-scoped). */
export function EntitySearch({
  onPick,
  placeholder = "Search entities…",
  value,
  onClear,
  className,
  autoFocus,
}: {
  onPick: (node: GraphNode) => void;
  placeholder?: string;
  value?: GraphNode | null;
  onClear?: () => void;
  className?: string;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(q), 180);
    return () => window.clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const results = useEntitySearch(debounced);
  const items = debounced ? results.data ?? [] : [];

  const pick = (node: GraphNode) => {
    onPick(node);
    setQ("");
    setOpen(false);
  };

  if (value) {
    return (
      <div className={cn("flex h-10 items-center gap-2 rounded-lg bg-white px-3 text-sm shadow-inset", className)}>
        <EntitySwatch type={value.type} />
        <span className="min-w-0 flex-1 truncate font-medium">{value.name}</span>
        <button onClick={onClear} className="rounded p-0.5 text-graphite-400 hover:text-graphite-800" aria-label="Clear">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div ref={box} className={cn("relative", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-graphite-400" />
      <input
        value={q}
        autoFocus={autoFocus}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, items.length - 1));
          else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
          else if (e.key === "Enter" && items[active]) pick(items[active]);
          else if (e.key === "Escape") setOpen(false);
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-10 w-full rounded-lg bg-white pl-9 pr-8 text-sm shadow-inset outline-none transition-shadow placeholder:text-graphite-400 focus:shadow-[inset_0_0_0_1.5px_#FF7849,0_0_0_4px_rgba(255,120,73,0.12)]"
      />
      {results.isFetching && debounced && (
        <Loader2 className="absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-graphite-400" />
      )}
      <AnimatePresence>
        {open && debounced && (
          <motion.ul
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 max-h-72 overflow-y-auto rounded-xl bg-white p-1.5 shadow-lift ring-1 ring-graphite-900/10"
            role="listbox"
          >
            {items.length === 0 && !results.isFetching && (
              <li className="px-3 py-2 text-sm text-graphite-500">No matching entities</li>
            )}
            {items.map((node, i) => (
              <li key={node.id}>
                <button
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(node)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm",
                    i === active ? "bg-sand-100" : "hover:bg-sand-50",
                  )}
                >
                  <EntitySwatch type={node.type} />
                  <span className="min-w-0 flex-1 truncate">{node.name}</span>
                  <span className="font-mono text-[0.6rem] uppercase tracking-wider text-graphite-400">
                    {styleFor(node.type).label}
                  </span>
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}
