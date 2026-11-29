import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { motion } from "framer-motion";
import { ArrowUp, SlidersHorizontal, Square } from "lucide-react";
import { Popover } from "@/components/ui/Popover";
import type { RetrievalMode, RetrievalSettings } from "@/lib/api";
import { cn } from "@/lib/cn";
import { MODES } from "./modes";

export const DEFAULT_SETTINGS: RetrievalSettings = {
  top_k: 8,
  score_threshold: 0.35,
  graph_depth: 4,
  max_facts: 25,
  context_chunks: 10,
  context_token_limit: 6000,
  rerank: true,
  vector_weight: 0.5,
};

export function ModeSelector({ mode, onChange, compact }: { mode: RetrievalMode; onChange: (m: RetrievalMode) => void; compact?: boolean }) {
  return (
    <div className="flex rounded-lg bg-graphite-900/[0.05] p-0.5" role="radiogroup" aria-label="Retrieval mode">
      {MODES.map((m) => (
        <button
          key={m.value}
          role="radio"
          aria-checked={mode === m.value}
          title={m.description}
          onClick={() => onChange(m.value)}
          className={cn(
            "relative flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
            mode === m.value ? "text-graphite-900" : "text-graphite-500 hover:text-graphite-800",
          )}
        >
          {mode === m.value && (
            <motion.span layoutId="mode-pill" className="absolute inset-0 rounded-md bg-white shadow-card ring-1 ring-graphite-900/[0.06]" transition={{ type: "spring", stiffness: 500, damping: 38 }} />
          )}
          <m.icon className={cn("relative h-3.5 w-3.5", mode === m.value && "text-persimmon-600")} />
          <span className="relative">{compact ? m.short : m.label}</span>
        </button>
      ))}
    </div>
  );
}

function Range({ label, value, min, max, step, format, onChange, hint }: {
  label: string; value: number; min: number; max: number; step: number; format?: (v: number) => string; onChange: (v: number) => void; hint?: string;
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between text-xs">
        <span className="font-medium text-graphite-800">{label}</span>
        <span className="font-mono tabular-nums text-graphite-600">{format ? format(value) : value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="mt-1 w-full accent-persimmon-500" />
      {hint && <span className="text-[0.68rem] leading-snug text-graphite-500">{hint}</span>}
    </label>
  );
}

export function SettingsPopover({ value, onChange, mode }: { value: RetrievalSettings; onChange: (s: RetrievalSettings) => void; mode: RetrievalMode }) {
  const set = <K extends keyof RetrievalSettings>(k: K, v: RetrievalSettings[K]) => onChange({ ...value, [k]: v });
  const changed = JSON.stringify(value) !== JSON.stringify(DEFAULT_SETTINGS);
  return (
    <Popover
      align="end"
      panelClassName="w-80 !bottom-[calc(100%+8px)] !top-auto p-4"
      trigger={({ toggle, open }) => (
        <button
          onClick={toggle}
          aria-expanded={open}
          aria-label="Retrieval settings"
          className={cn("relative flex h-8 w-8 items-center justify-center rounded-lg text-graphite-500 transition-colors hover:bg-graphite-900/5 hover:text-graphite-900", open && "bg-graphite-900/5 text-graphite-900")}
        >
          <SlidersHorizontal className="h-4 w-4" />
          {changed && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-persimmon-500" />}
        </button>
      )}
    >
      {() => (
        <div className="space-y-4">
          <div className="flex items-baseline justify-between">
            <p className="eyebrow">Retrieval settings</p>
            {changed && (
              <button onClick={() => onChange(DEFAULT_SETTINGS)} className="text-xs text-cobalt-700 hover:text-cobalt-500">
                Reset
              </button>
            )}
          </div>
          {mode !== "graph" && (
            <>
              <Range label="Top-K passages" value={value.top_k} min={1} max={20} step={1} onChange={(v) => set("top_k", v)} />
              <Range label="Similarity threshold" value={value.score_threshold} min={0} max={0.9} step={0.05} format={(v) => v.toFixed(2)} onChange={(v) => set("score_threshold", v)} />
            </>
          )}
          {mode !== "standard" && (
            <>
              <Range label="Graph traversal depth" value={value.graph_depth} min={1} max={5} step={1} format={(v) => `${v} hop${v === 1 ? "" : "s"}`} onChange={(v) => set("graph_depth", v)} />
              <Range label="Max graph facts" value={value.max_facts} min={5} max={60} step={5} onChange={(v) => set("max_facts", v)} />
            </>
          )}
          {mode === "hybrid" && (
            <Range label="Vector vs graph weight" value={value.vector_weight} min={0} max={1} step={0.1} format={(v) => `${Math.round(v * 100)} / ${Math.round((1 - v) * 100)}`} onChange={(v) => set("vector_weight", v)} hint="Share of the fused ranking given to semantic search vs graph evidence." />
          )}
          <Range label="Context budget" value={value.context_token_limit} min={1000} max={16000} step={500} format={(v) => `${(v / 1000).toFixed(1)}k tokens`} onChange={(v) => set("context_token_limit", v)} />
          <label className="flex items-center justify-between text-xs font-medium text-graphite-800">
            Keyword reranking
            <input type="checkbox" checked={value.rerank} onChange={(e) => set("rerank", e.target.checked)} className="h-4 w-4 accent-persimmon-500" />
          </label>
        </div>
      )}
    </Popover>
  );
}

export function Composer({
  onSend,
  onStop,
  busy,
  mode,
  onModeChange,
  settings,
  onSettingsChange,
  autoFocus,
}: {
  onSend: (text: string) => void;
  onStop: () => void;
  busy: boolean;
  mode: RetrievalMode;
  onModeChange: (m: RetrievalMode) => void;
  settings: RetrievalSettings;
  onSettingsChange: (s: RetrievalSettings) => void;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    onSend(t);
    setText("");
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="rounded-2xl bg-white shadow-lift ring-1 ring-graphite-900/10 transition-shadow focus-within:ring-2 focus-within:ring-persimmon-500/60">
      <textarea
        ref={ref}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        rows={1}
        maxLength={4000}
        placeholder="Ask about your documents… (Shift + Enter for a new line)"
        aria-label="Ask a question"
        className="block max-h-[200px] w-full resize-none rounded-t-2xl bg-transparent px-4 pb-2 pt-3.5 text-[0.95rem] leading-relaxed outline-none placeholder:text-graphite-400 focus-visible:ring-0 focus-visible:ring-offset-0"
      />
      <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
        <div className="flex min-w-0 items-center gap-1">
          <div className="hidden sm:block">
            <ModeSelector mode={mode} onChange={onModeChange} />
          </div>
          <div className="sm:hidden">
            <ModeSelector mode={mode} onChange={onModeChange} compact />
          </div>
          <SettingsPopover value={settings} onChange={onSettingsChange} mode={mode} />
        </div>
        {busy ? (
          <button onClick={onStop} aria-label="Stop generating" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-graphite-900 text-sand-100 transition-colors hover:bg-graphite-800">
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        ) : (
          <button onClick={send} disabled={!text.trim()} aria-label="Send" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-persimmon-500 text-graphite-950 transition-all hover:bg-persimmon-600 hover:text-white disabled:bg-graphite-900/10 disabled:text-graphite-400">
            <ArrowUp className="h-4 w-4" strokeWidth={2.5} />
          </button>
        )}
      </div>
    </div>
  );
}
