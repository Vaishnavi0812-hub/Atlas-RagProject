import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUpRight, FileText, MessageSquarePlus, MessagesSquare, MoreHorizontal, PanelLeft, Pencil, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { TextField } from "@/components/ui/Field";
import { MenuItem, Popover } from "@/components/ui/Popover";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { Composer, DEFAULT_SETTINGS } from "@/components/chat/Composer";
import { AssistantMessage, UserBubble, sourceHref } from "@/components/chat/MessageView";
import { MODES } from "@/components/chat/modes";
import { useWorkspaceIds } from "@/hooks/useDocuments";
import { api, type AnswerSource, type ChatMessage, type RetrievalMode, type RetrievalSettings } from "@/lib/api";
import { cn } from "@/lib/cn";
import { timeAgo } from "@/lib/format";
import { ease } from "@/lib/motion";

const EXAMPLES = [
  "Which projects could be affected if Vendor Alpha fails to deliver, and do any have contracts expiring soon?",
  "Which components come from a single supplier, and what depends on them?",
  "When does Contract 123 expire, and what are the renewal terms?",
  "Summarise our quality and compliance obligations to suppliers.",
];

const chatKeys = {
  list: (ws: string) => ["workspace", ws, "conversations"] as const,
  messages: (ws: string, id: string) => ["workspace", ws, "conversations", id, "messages"] as const,
};

function placeholder(convId: string, mode: RetrievalMode, id = `pending-${Date.now()}`): ChatMessage {
  return {
    id,
    conversation_id: convId,
    role: "assistant",
    content: "",
    mode,
    status: "streaming",
    error: null,
    question: null,
    sources: [],
    graph: {},
    steps: [],
    followups: [],
    settings: {},
    metrics: {},
    feedback: null,
    created_at: null,
  };
}

export function ChatPage() {
  const { orgId, wsId, workspace } = useWorkspaceIds();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const convId = params.get("c");

  const [mode, setMode] = useState<RetrievalMode>("hybrid");
  const [settings, setSettings] = useState<RetrievalSettings>(DEFAULT_SETTINGS);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [citation, setCitation] = useState<AnswerSource | null>(null);
  const [showSidebar, setShowSidebar] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const conversations = useQuery({
    queryKey: chatKeys.list(wsId ?? "none"),
    queryFn: () => api.chat.list(orgId!, wsId!),
    enabled: !!orgId && !!wsId,
  });
  const history = useQuery({
    queryKey: chatKeys.messages(wsId ?? "none", convId ?? "none"),
    queryFn: () => api.chat.messages(orgId!, wsId!, convId!),
    enabled: !!orgId && !!wsId && !!convId,
  });

  // Server state is the source of truth whenever nothing is streaming.
  useEffect(() => {
    if (streamingId) return;
    setMessages(convId ? history.data ?? [] : []);
  }, [history.data, convId, streamingId]);

  useEffect(() => {
    const conv = conversations.data?.find((c) => c.id === convId);
    if (conv) setMode(conv.mode);
  }, [convId, conversations.data]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: streamingId ? "auto" : "smooth", block: "end" });
  }, [messages, streamingId]);

  useEffect(() => () => abort.current?.abort(), []);

  // Deep links from Insights: /chat?ask=…&mode=graph starts a new conversation once.
  const asked = useRef(false);
  useEffect(() => {
    const q = params.get("ask");
    if (!q || asked.current || !orgId || !wsId) return;
    asked.current = true;
    const m = params.get("mode") as RetrievalMode | null;
    if (m && MODES.some((x) => x.value === m)) setMode(m);
    setParams({}, { replace: true });
    void sendWith(q, m && MODES.some((x) => x.value === m) ? m : mode, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, wsId]);

  const patch = useCallback((id: string, update: (m: ChatMessage) => ChatMessage) => {
    setMessages((list) => list.map((m) => (m.id === id ? update(m) : m)));
  }, []);

  const run = useCallback(
    async (targetId: string, conversation: string, start: (signal: AbortSignal, handlers: Parameters<typeof api.chat.ask>[4]) => Promise<void>) => {
      const controller = new AbortController();
      abort.current = controller;
      setStreamingId(targetId);
      let finalId = targetId;
      await start(controller.signal, {
        onRetrieval: (d) => patch(targetId, (m) => ({ ...m, steps: d.steps, sources: d.sources, graph: d.graph })),
        onToken: (t) => patch(targetId, (m) => ({ ...m, content: m.content + t })),
        onDone: (msg) => {
          finalId = msg.id;
          patch(targetId, () => msg);
        },
        onError: (error) => patch(targetId, (m) => ({ ...m, status: "error", error })),
      });
      if (controller.signal.aborted) {
        patch(targetId, (m) => ({ ...m, status: "interrupted", error: "Stopped." }));
      }
      setStreamingId(null);
      abort.current = null;
      void finalId;
      qc.invalidateQueries({ queryKey: chatKeys.messages(wsId!, conversation) });
      qc.invalidateQueries({ queryKey: chatKeys.list(wsId!) });
    },
    [patch, qc, wsId],
  );

  const send = (text: string) => sendWith(text, mode, convId);

  const sendWith = async (text: string, useMode: RetrievalMode, existing: string | null) => {
    if (!orgId || !wsId || streamingId) return;
    const mode = useMode;
    let conversation = existing;
    if (!conversation) {
      try {
        const created = await api.chat.create(orgId, wsId, mode);
        conversation = created.id;
        setParams({ c: created.id }, { replace: true });
      } catch (e) {
        toast({ title: "Couldn’t start a conversation", description: (e as Error).message, tone: "error" });
        return;
      }
    }
    const user: ChatMessage = { ...placeholder(conversation, mode, `user-${Date.now()}`), role: "user", content: text, status: "complete" };
    const pending = placeholder(conversation, mode);
    setMessages((list) => [...list, user, pending]);
    await run(pending.id, conversation, (signal, handlers) =>
      api.chat.ask(orgId, wsId, conversation!, { content: text, mode, settings }, handlers, signal),
    );
  };

  const regenerate = async (message: ChatMessage, newMode?: RetrievalMode) => {
    if (!orgId || !wsId || !convId || streamingId) return;
    const useMode = newMode ?? (message.mode as RetrievalMode) ?? mode;
    patch(message.id, () => placeholder(convId, useMode, message.id));
    await run(message.id, convId, (signal, handlers) =>
      api.chat.regenerate(orgId, wsId, convId, message.id, { mode: useMode, settings }, handlers, signal),
    );
  };

  const feedback = async (message: ChatMessage, rating: 1 | -1) => {
    if (!orgId || !wsId || !convId) return;
    const next = message.feedback === rating ? 0 : rating;
    patch(message.id, (m) => ({ ...m, feedback: next === 0 ? null : next }));
    try {
      await api.chat.feedback(orgId, wsId, convId, message.id, next);
      if (next) toast({ title: "Thanks for the feedback", tone: "info" });
    } catch {
      patch(message.id, (m) => ({ ...m, feedback: message.feedback }));
    }
  };

  const newChat = () => {
    abort.current?.abort();
    setParams({}, { replace: false });
    setShowSidebar(false);
  };

  const loading = !!convId && history.isLoading;

  return (
    <div className="-mx-4 -mb-16 -mt-8 flex h-[calc(100vh-4rem)] md:-mx-8 md:-mt-12">
      {/* Conversations */}
      <aside
        className={cn(
          "absolute inset-y-0 left-0 z-30 w-72 shrink-0 border-r hairline bg-sand-50 transition-transform duration-300 lg:static lg:translate-x-0",
          showSidebar ? "translate-x-0 shadow-lift" : "-translate-x-full",
        )}
      >
        <ConversationList
          activeId={convId}
          loading={conversations.isLoading}
          items={conversations.data ?? []}
          onSelect={(id) => {
            setParams({ c: id });
            setShowSidebar(false);
          }}
          onNew={newChat}
          onClose={() => setShowSidebar(false)}
          onDeleted={(id) => {
            if (id === convId) setParams({});
          }}
        />
      </aside>

      <section className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b hairline px-4 lg:hidden">
          <button onClick={() => setShowSidebar(true)} className="rounded-md p-1.5 text-graphite-600 hover:bg-graphite-900/5" aria-label="Show conversations">
            <PanelLeft className="h-4 w-4" />
          </button>
          <span className="truncate text-sm font-medium">{conversations.data?.find((c) => c.id === convId)?.title ?? "New conversation"}</span>
        </div>

        <div className="scrollbar-thin flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-8 md:px-6">
            {loading ? (
              <div className="space-y-6">
                <Skeleton className="ml-auto h-12 w-2/3 rounded-2xl" />
                <Skeleton className="h-40 w-full rounded-2xl" />
              </div>
            ) : messages.length === 0 ? (
              <EmptyChat workspaceName={workspace?.name} mode={mode} onPick={send} onMode={setMode} />
            ) : (
              <div className="space-y-8">
                {messages.map((m, i) =>
                  m.role === "user" ? (
                    <UserBubble key={m.id} message={m} />
                  ) : (
                    <AssistantMessage
                      key={m.id}
                      message={m}
                      streaming={streamingId === m.id}
                      isLast={i === messages.length - 1}
                      onCite={setCitation}
                      onRegenerate={(newMode) => regenerate(m, newMode)}
                      onFeedback={(r) => feedback(m, r)}
                      onFollowUp={send}
                    />
                  ),
                )}
              </div>
            )}
            <div ref={bottom} className="h-4" />
          </div>
        </div>

        <div className="shrink-0 bg-gradient-to-t from-sand-100 via-sand-100 to-sand-100/0 px-4 pb-4 pt-2 md:px-6">
          <div className="mx-auto w-full max-w-3xl">
            <Composer
              onSend={send}
              onStop={() => abort.current?.abort()}
              busy={!!streamingId}
              mode={mode}
              onModeChange={setMode}
              settings={settings}
              onSettingsChange={setSettings}
              autoFocus
            />
            <p className="mt-2 text-center text-[0.68rem] text-graphite-400">
              Answers cite your documents. Check important details against the sources.
            </p>
          </div>
        </div>
      </section>

      <Modal
        open={!!citation}
        onClose={() => setCitation(null)}
        title={citation ? `Source ${citation.index}` : ""}
        description={citation ? `${citation.filename}${citation.page_number ? ` · page ${citation.page_number}` : ""}` : undefined}
        footer={
          citation && (
            <>
              <Button variant="secondary" onClick={() => setCitation(null)}>
                Close
              </Button>
              <Button icon={<ArrowUpRight className="h-4 w-4" />} onClick={() => navigate(sourceHref(citation))}>
                Open in document
              </Button>
            </>
          )
        }
      >
        {citation && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2 font-mono text-[0.62rem] uppercase tracking-wider text-graphite-500">
              {citation.origins.map((o) => (
                <span key={o} className={cn("rounded px-1.5 py-0.5", o === "graph" ? "bg-cobalt-100 text-cobalt-700" : "bg-gold-100 text-gold-700")}>
                  {o === "graph" ? "graph evidence" : "semantic match"}
                </span>
              ))}
              {citation.vector_score != null && <span>similarity {citation.vector_score.toFixed(2)}</span>}
              {citation.graph_score != null && <span>graph relevance {citation.graph_score.toFixed(2)}</span>}
            </div>
            <blockquote className="whitespace-pre-line rounded-xl bg-white p-4 text-sm leading-relaxed text-graphite-800 ring-1 ring-graphite-900/[0.06]">
              {citation.excerpt}
            </blockquote>
          </div>
        )}
      </Modal>
    </div>
  );
}

function EmptyChat({ workspaceName, mode, onPick, onMode }: { workspaceName?: string; mode: RetrievalMode; onPick: (q: string) => void; onMode: (m: RetrievalMode) => void }) {
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0, transition: { duration: 0.5, ease } }} className="pt-4 md:pt-10">
      <p className="eyebrow">Ask ATLAS · {workspaceName}</p>
      <h1 className="mt-3 font-display text-[2.4rem] leading-[1.05] tracking-[-0.02em] md:text-[2.9rem]">
        Questions that span <em className="pr-1 italic text-persimmon-600">many</em> documents.
      </h1>
      <p className="mt-3 max-w-xl text-[0.95rem] leading-relaxed text-graphite-600">
        Every answer cites its sources. Choose how ATLAS retrieves evidence:
      </p>
      <div className="mt-6 grid gap-2.5 sm:grid-cols-3">
        {MODES.map((m) => (
          <button
            key={m.value}
            onClick={() => onMode(m.value)}
            className={cn(
              "rounded-xl p-3.5 text-left ring-1 transition-all",
              mode === m.value ? "bg-white shadow-card ring-2 ring-persimmon-500" : "bg-white/50 ring-graphite-900/10 hover:bg-white",
            )}
          >
            <m.icon className={cn("h-4 w-4", mode === m.value ? "text-persimmon-600" : "text-graphite-500")} />
            <p className="mt-2 text-sm font-medium">{m.label}</p>
            <p className="mt-1 text-xs leading-relaxed text-graphite-500">{m.description}</p>
          </button>
        ))}
      </div>
      <p className="eyebrow mt-8">Try asking</p>
      <ul className="mt-3 space-y-2">
        {EXAMPLES.map((q) => (
          <li key={q}>
            <button onClick={() => onPick(q)} className="group flex w-full items-center gap-3 rounded-xl bg-white/50 px-4 py-3 text-left text-sm text-graphite-700 ring-1 ring-graphite-900/[0.07] transition-all hover:bg-white hover:text-graphite-900 hover:shadow-card">
              <MessagesSquare className="h-4 w-4 shrink-0 text-graphite-400 group-hover:text-persimmon-600" />
              <span className="flex-1">{q}</span>
              <ArrowUpRight className="h-4 w-4 text-graphite-300 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-persimmon-600" />
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-6 flex items-center gap-1.5 text-xs text-graphite-500">
        <FileText className="h-3.5 w-3.5" /> Answers come only from documents processed in this workspace.{" "}
        <Link to="/documents" className="font-medium text-cobalt-700 hover:text-cobalt-500">
          Manage documents
        </Link>
      </p>
    </motion.div>
  );
}

function ConversationList({
  items,
  activeId,
  loading,
  onSelect,
  onNew,
  onClose,
  onDeleted,
}: {
  items: { id: string; title: string; mode: RetrievalMode; updated_at: string }[];
  activeId: string | null;
  loading: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const { orgId, wsId } = useWorkspaceIds();
  const qc = useQueryClient();
  const toast = useToast();
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: chatKeys.list(wsId!) });

  const rename = useMutation({
    mutationFn: (v: { id: string; title: string }) => api.chat.rename(orgId!, wsId!, v.id, v.title),
    onSuccess: () => {
      refresh();
      setRenaming(null);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.chat.remove(orgId!, wsId!, id),
    onSuccess: (_, id) => {
      refresh();
      onDeleted(id);
      setDeleting(null);
      toast({ title: "Conversation deleted" });
    },
  });

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 p-3">
        <Button className="flex-1" variant="dark" size="sm" icon={<MessageSquarePlus className="h-4 w-4" />} onClick={onNew}>
          New conversation
        </Button>
        <button onClick={onClose} className="rounded-md p-1.5 text-graphite-500 hover:bg-graphite-900/5 lg:hidden" aria-label="Hide conversations">
          <X className="h-4 w-4" />
        </button>
      </div>
      <p className="eyebrow px-4 pb-1 pt-2">History</p>
      <div className="scrollbar-thin flex-1 overflow-y-auto px-2 pb-4">
        {loading && Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="mx-2 my-2 h-9" />)}
        {!loading && items.length === 0 && <p className="px-3 py-4 text-xs text-graphite-500">Your conversations will appear here. They’re private to you.</p>}
        <AnimatePresence initial={false}>
          {items.map((c) => {
            const ModeIcon = MODES.find((m) => m.value === c.mode)?.icon ?? MessagesSquare;
            return (
              <motion.div key={c.id} layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, height: 0 }} className="group relative">
                <button
                  onClick={() => onSelect(c.id)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 pr-8 text-left transition-colors",
                    c.id === activeId ? "bg-white shadow-card ring-1 ring-graphite-900/[0.06]" : "hover:bg-white/60",
                  )}
                >
                  <ModeIcon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", c.id === activeId ? "text-persimmon-600" : "text-graphite-400")} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-graphite-800">{c.title}</span>
                    <span className="block text-[0.65rem] text-graphite-400">{timeAgo(c.updated_at)}</span>
                  </span>
                </button>
                <div className="absolute right-1.5 top-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                  <Popover
                    align="end"
                    panelClassName="w-40"
                    trigger={({ toggle }) => (
                      <button onClick={toggle} className="rounded p-1 text-graphite-400 hover:bg-graphite-900/5 hover:text-graphite-800" aria-label={`Options for ${c.title}`}>
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    )}
                  >
                    {(close) => (
                      <>
                        <MenuItem icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => { close(); setRenaming({ id: c.id, title: c.title }); }}>
                          Rename
                        </MenuItem>
                        <MenuItem tone="danger" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => { close(); setDeleting({ id: c.id, title: c.title }); }}>
                          Delete
                        </MenuItem>
                      </>
                    )}
                  </Popover>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      <Modal
        open={!!renaming}
        onClose={() => setRenaming(null)}
        size="sm"
        title="Rename conversation"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRenaming(null)}>
              Cancel
            </Button>
            <Button loading={rename.isPending} disabled={!renaming?.title.trim()} onClick={() => renaming && rename.mutate(renaming)}>
              Save
            </Button>
          </>
        }
      >
        {renaming && (
          <form onSubmit={(e) => { e.preventDefault(); if (renaming.title.trim()) rename.mutate(renaming); }}>
            <TextField label="Title" value={renaming.title} maxLength={200} onChange={(e) => setRenaming({ ...renaming, title: e.target.value })} />
          </form>
        )}
      </Modal>
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        loading={remove.isPending}
        title="Delete conversation?"
        description={<>“{deleting?.title}” and all its answers will be permanently deleted.</>}
        confirmLabel="Delete"
      />
    </div>
  );
}
