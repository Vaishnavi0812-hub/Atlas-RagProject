/**
 * Typed client for the ATLAS API. Requests go through the Vite proxy
 * (`/api` → FastAPI), so the httpOnly session cookie is same-origin.
 */

export const API_BASE = "/api/v1";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public detail?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function messageFromDetail(detail: unknown, status: number): string {
  if (detail && typeof detail === "object" && "detail" in detail) {
    const d = (detail as { detail: unknown }).detail;
    // Unexpected server errors carry a request id to quote when reporting them.
    const ref = (detail as { request_id?: unknown }).request_id;
    if (typeof d === "string") return typeof ref === "string" ? `${d} Reference: ${ref.slice(0, 12)}` : d;
    // FastAPI validation errors: [{ msg, loc, ... }]
    if (Array.isArray(d) && d.length && typeof d[0]?.msg === "string") {
      return String(d[0].msg).replace(/^Value error, /, "");
    }
  }
  if (status === 429) return "Too many attempts. Please wait a moment and try again.";
  if (status >= 500) return "The server ran into a problem. Please try again.";
  return `Request failed (${status})`;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "same-origin",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });

  if (!response.ok) {
    let detail: unknown;
    try {
      detail = await response.json();
    } catch {
      detail = undefined;
    }
    throw new ApiError(response.status, messageFromDetail(detail, response.status), detail);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const json = (body: unknown) => JSON.stringify(body);

// ---------------------------------------------------------------- Types

export type Role = "owner" | "admin" | "editor" | "viewer";
export type WorkspaceVisibility = "organization" | "restricted";
export type WorkspaceColor = "persimmon" | "cobalt" | "gold" | "graphite" | "sand";

export type User = {
  id: string;
  email: string;
  full_name: string;
  created_at: string;
  last_login_at: string | null;
};

export type Membership = {
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  role: Role;
};

export type MeResponse = { user: User; memberships: Membership[] };
export type AuthResponse = MeResponse & { access_token: string; expires_at: string };

export type Organization = {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  role: Role;
  member_count: number;
  workspace_count: number;
};

export type Member = {
  user_id: string;
  email: string;
  full_name: string;
  role: Role;
  joined_at: string;
  is_you: boolean;
};

export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";

export type Invitation = {
  id: string;
  email: string;
  role: Role;
  status: InvitationStatus;
  invited_by_name: string | null;
  created_at: string;
  expires_at: string;
};

export type InvitationCreated = Invitation & { invite_url: string; token: string };

export type InvitationPreview = {
  organization_name: string;
  email: string;
  role: Role;
  invited_by_name: string | null;
  status: InvitationStatus;
  expires_at: string;
};

export type WorkspaceSettings = {
  chunk_size: number;
  chunk_overlap: number;
  viewers_can_download: boolean;
};

export type Workspace = {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string | null;
  visibility: WorkspaceVisibility;
  color: WorkspaceColor;
  created_at: string;
  role: Role;
  permissions: { can_view: boolean; can_edit: boolean; can_manage: boolean };
  settings: WorkspaceSettings;
};

export type WorkspaceInput = {
  name: string;
  description?: string | null;
  visibility: WorkspaceVisibility;
  color: WorkspaceColor;
  settings?: WorkspaceSettings;
};

// ---- Documents

export type DocumentStatus = "queued" | "processing" | "completed" | "failed";
export type FileType = "pdf" | "docx" | "txt" | "markdown";

export type DocumentItem = {
  id: string;
  workspace_id: string;
  filename: string;
  file_type: FileType;
  content_type: string;
  size_bytes: number;
  status: DocumentStatus;
  stage: string;
  stage_label: string;
  progress: number;
  error: string | null;
  page_count: number | null;
  char_count: number | null;
  word_count: number | null;
  chunk_count: number;
  entity_count: number;
  relationship_count: number;
  uploaded_by_name: string | null;
  created_at: string;
  processing_started_at: string | null;
  processing_completed_at: string | null;
  processing_ms: number | null;
  metadata: Record<string, unknown> & { title?: string; author?: string; headings?: string[] };
};

export type ProcessingEvent = {
  stage: string;
  label: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  detail: string | null;
};

export type ProcessingJob = {
  id: string;
  kind: "ingest" | "reprocess" | "retry";
  status: "queued" | "running" | "completed" | "failed";
  attempt: number;
  stage: string;
  progress: number;
  error: string | null;
  events: ProcessingEvent[];
  settings_snapshot: { chunk_size?: number; chunk_overlap?: number };
  triggered_by_name: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
};

export type DocumentDetail = DocumentItem & {
  content_hash: string;
  embedding_model: string | null;
  jobs: ProcessingJob[];
  can_download: boolean;
};

export type Chunk = {
  id: string;
  chunk_index: number;
  page_number: number | null;
  page_end: number | null;
  char_start: number;
  char_end: number;
  token_estimate: number;
  content: string;
};

export type ChunkPage = { items: Chunk[]; total: number; offset: number; limit: number };

export type UploadResult = {
  documents: DocumentItem[];
  errors: { filename: string; error: string; existing_document_id: string | null }[];
};

export type DocumentStats = {
  total: number;
  completed: number;
  in_progress: number;
  failed: number;
  chunks: number;
  entities: number;
  relationships: number;
  size_bytes: number;
  graph_extraction_enabled: boolean;
};

export type DocumentFilters = { q?: string; status?: string; file_type?: string };

// ---- Knowledge graph

export type GraphNode = {
  id: string;
  name: string;
  type: string;
  description: string | null;
  confidence: number | null;
  mention_count: number;
  document_count: number;
  aliases: string[];
  degree?: number;
};

export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  type: string;
  description: string | null;
  confidence: number | null;
  evidence_count: number;
  document_count: number;
};

export type GraphData = { nodes: GraphNode[]; edges: GraphEdge[]; truncated: boolean; unconnected?: number };

export type GraphStats = {
  entities: number;
  relationships: number;
  possible_duplicates: number;
  entity_types: Record<string, number>;
  relationship_types: Record<string, number>;
};

export type Evidence = {
  id: string;
  document_id: string;
  filename: string;
  chunk_id: string;
  chunk_index: number;
  page_number: number | null;
  evidence: string;
  confidence: number;
  surface_form?: string | null;
  description?: string | null;
};

export type EntityRef = { id: string; name: string; type: string };
export type EntityRelation = GraphEdge & { direction: "in" | "out"; other: EntityRef };

export type EntityDetail = GraphNode & {
  properties: Record<string, string>;
  document_ids: string[];
  outgoing: EntityRelation[];
  incoming: EntityRelation[];
  possible_duplicates: (EntityRef & { score: number })[];
  mentions: Evidence[];
  documents: { id: string; filename: string; mention_count: number }[];
};

export type GraphPath = { length: number; nodes: GraphNode[]; edges: GraphEdge[] };

// ---- Chat

export type RetrievalMode = "standard" | "graph" | "hybrid";

export type RetrievalSettings = {
  top_k: number;
  score_threshold: number;
  graph_depth: number;
  max_facts: number;
  context_chunks: number;
  context_token_limit: number;
  rerank: boolean;
  vector_weight: number;
};

export type Conversation = { id: string; title: string; mode: RetrievalMode; created_at: string; updated_at: string };

export type AnswerSource = {
  index: number;
  chunk_id: string;
  document_id: string;
  filename: string;
  page_number: number | null;
  chunk_index: number;
  excerpt: string;
  score: number;
  vector_score: number | null;
  graph_score: number | null;
  origins: ("vector" | "graph")[];
  cited: boolean;
};

export type AnswerFact = {
  relationship_id: string;
  source: EntityRef;
  type: string;
  target: EntityRef;
  description: string | null;
  evidence: string | null;
  confidence: number;
  score: number;
  hop: number;
  source_index: number | null;
};

export type PathStep = { id?: string; name?: string; type: string; relationship_id?: string; forward?: boolean };

export type AnswerGraph = {
  entities?: (EntityRef & { matched_from: string | null })[];
  facts?: AnswerFact[];
  paths?: PathStep[][];
};

export type RetrievalStep = { name: string; label: string; detail: string; ms: number };

export type ChatMessage = {
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  mode: RetrievalMode | null;
  status: "streaming" | "complete" | "error" | "interrupted";
  error: string | null;
  question: string | null;
  sources: AnswerSource[];
  graph: AnswerGraph;
  steps: RetrievalStep[];
  followups: string[];
  settings: Partial<RetrievalSettings>;
  metrics: {
    latency_ms?: number;
    retrieval_ms?: number;
    generation_ms?: number;
    first_token_ms?: number | null;
    answer_model?: string | null;
    input_tokens?: number;
    output_tokens?: number;
    cost_usd?: number | null;
    sources?: number;
    facts?: number;
    cited_sources?: number;
  };
  feedback: 1 | -1 | null;
  created_at: string | null;
};

// ---- Comparison lab & evaluation

export type Scores = {
  precision_at_k?: number;
  recall_at_k?: number;
  mrr?: number;
  hit_at_k?: boolean;
  k?: number;
  faithfulness?: number | null;
  answer_relevance?: number;
  correctness?: number | null;
  context_relevance?: number | null;
  citation_coverage?: number | null;
  claims_total?: number;
  claims_supported?: number;
  unsupported_claims?: string[];
  judge_rationale?: string;
  judge_error?: string;
};

export type ModeResult = {
  mode: RetrievalMode;
  error?: string;
  question?: string;
  answer?: string;
  sources?: AnswerSource[];
  graph?: AnswerGraph;
  steps?: RetrievalStep[];
  metrics?: {
    latency_ms: number;
    retrieval_ms: number;
    generation_ms: number;
    input_tokens: number;
    output_tokens: number;
    cost_usd: number | null;
    answer_model: string | null;
    sources: number;
    facts: number;
    documents: number;
    judge_tokens?: number;
  };
  scores?: Scores;
};

export type ComparisonSummary = {
  id: string;
  question: string;
  created_at: string;
  modes: RetrievalMode[];
  scores: Record<string, Scores>;
  latency: Record<string, number | null>;
};

export type EvalDataset = { id: string; name: string; description: string | null; questions: number; created_at: string };
export type EvalQuestion = { id: string; question: string; expected_answer: string | null; expected_document_ids: string[]; tags: string[] };
export type ModeSummary = {
  questions: number;
  errors: number;
  precision_at_k: number | null;
  recall_at_k: number | null;
  mrr: number | null;
  faithfulness: number | null;
  answer_relevance: number | null;
  correctness: number | null;
  context_relevance: number | null;
  citation_coverage: number | null;
  retrieval_success: number | null;
  answered_rate: number | null;
  latency_avg_ms: number | null;
  latency_p50_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  judge_tokens: number;
  cost_usd: number | null;
  human_rating: number | null;
  human_rated: number;
};
export type EvalRun = {
  id: string;
  dataset_id: string;
  name: string;
  modes: RetrievalMode[];
  settings: Partial<RetrievalSettings>;
  k: number;
  use_judge: boolean;
  status: "queued" | "running" | "completed" | "failed";
  progress: number;
  total: number;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  summary: Record<string, ModeSummary>;
};
export type EvalResult = {
  id: string;
  question_id: string | null;
  question: string;
  expected_answer: string | null;
  expected_document_ids: string[];
  mode: RetrievalMode;
  answer: string;
  retrieved_document_ids: string[];
  sources: { index: number; document_id: string; filename: string; page_number: number | null; origins: string[] }[];
  metrics: Scores & { sources?: number; facts?: number; answered?: boolean; cost_usd?: number | null };
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  error: string | null;
  human_rating: number | null;
  human_note: string | null;
};

// ---- Insights

export type Evidence2 = { text: string; document_id: string; chunk_id: string; filename: string; page_number: number | null; chunk_index: number };
export type ExpiryInfo = { expiry_date: string | null; days_to_expiry: number | null; expiry_status: "expired" | "expiring_soon" | "active" | "unknown" };
export type VendorInsight = EntityRef & {
  items: (EntityRef & { relation: string[]; single_source: boolean; products: EntityRef[]; projects: EntityRef[]; evidence: Evidence2 | null })[];
  projects: EntityRef[];
  contracts: (EntityRef & ExpiryInfo & { via_project: string })[];
  single_source_items: number;
};
export type ContractInsight = ExpiryInfo & {
  id: string;
  name: string;
  description: string | null;
  document_count: number;
  expiry_evidence: Evidence2 | null;
  values: { id: string; name: string; amount?: string; currency?: string; period?: string }[];
  value_evidence: Evidence2 | null;
  parties: EntityRef[];
  covers: EntityRef[];
};
export type ComplianceInsight = EntityRef & {
  description: string | null;
  governs: (EntityRef & { relation: string })[];
  responsible: (EntityRef & { relation: string })[];
  related: (EntityRef & { relation: string })[];
  documents: { id: string; filename: string }[];
  evidence: Evidence2 | null;
};
export type FinancialInsight = {
  id: string;
  name: string;
  description: string | null;
  amount: string | null;
  currency: string | null;
  period: string | null;
  unit: string | null;
  subjects: (EntityRef & { relation: string })[];
  evidence: Evidence2 | null;
};

export type StreamHandlers = {
  onRetrieval?: (data: { steps: RetrievalStep[]; sources: AnswerSource[]; graph: AnswerGraph }) => void;
  onToken?: (text: string) => void;
  onDone?: (message: ChatMessage) => void;
  onError?: (message: string) => void;
};

/** POST that returns server-sent events (EventSource can't send POST bodies). */
export async function streamEvents(path: string, body: unknown, handlers: StreamHandlers, signal?: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if ((e as Error).name !== "AbortError") handlers.onError?.("Couldn’t reach the server.");
    return;
  }
  if (!response.ok || !response.body) {
    let detail: unknown;
    try {
      detail = await response.json();
    } catch {
      detail = undefined;
    }
    handlers.onError?.(messageFromDetail(detail, response.status));
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split: number;
      while ((split = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        let event = "message";
        let data = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("event: ")) event = line.slice(7);
          else if (line.startsWith("data: ")) data += line.slice(6);
        }
        if (!data) continue;
        const payload = JSON.parse(data);
        if (event === "retrieval") handlers.onRetrieval?.(payload);
        else if (event === "token") handlers.onToken?.(payload.text);
        else if (event === "done") handlers.onDone?.(payload.message);
        else if (event === "error") handlers.onError?.(payload.message);
      }
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") handlers.onError?.("The connection was interrupted.");
  }
}

export type RelationshipDetail = GraphEdge & {
  source_entity: EntityRef;
  target_entity: EntityRef;
  evidence: Evidence[];
};

export type WorkspaceMember = {
  user_id: string;
  email: string;
  full_name: string;
  organization_role: Role;
  workspace_role: Role | null;
  effective_role: Role;
  access: "organization_admin" | "organization_wide" | "granted";
};

export type ActivityEvent = {
  id: string;
  action: string;
  summary: string;
  target_type: string | null;
  target_id: string | null;
  workspace_id: string | null;
  workspace_name: string | null;
  actor_id: string | null;
  actor_name: string | null;
  details: Record<string, unknown>;
  created_at: string;
};

export type DependencyStatus = {
  name: "postgres" | "neo4j" | "qdrant" | "redis";
  status: "ok" | "error";
  latency_ms: number | null;
  detail: string | null;
};

export type HealthReport = {
  status: "ok" | "degraded";
  app: string;
  environment: string;
  dependencies: DependencyStatus[];
};

// ---------------------------------------------------------------- Endpoints

// ---------------------------------------------------------------- analytics

export interface AnalyticsKpis {
  questions: number;
  answered: number;
  answer_errors: number;
  answer_success_rate: number | null;
  avg_latency_ms: number | null;
  p95_latency_ms: number | null;
  avg_first_token_ms: number | null;
  helpful: number;
  not_helpful: number;
  helpful_rate: number | null;
  citation_rate: number | null;
  active_users: number;
  documents: number;
  documents_processed: number;
  documents_failed: number;
  documents_pending: number;
  ingestion_success_rate: number | null;
  avg_processing_ms: number | null;
  chunks: number;
  entities: number;
  relationships: number;
  input_tokens: number;
  output_tokens: number;
  ai_requests: number;
  cost_usd: number | null;
}

export interface WorkspaceAnalytics {
  window_days: number;
  generated_at: string;
  kpis: AnalyticsKpis;
  daily: { date: string; questions: number; errors: number; documents: number; failed_documents: number; tokens: number }[];
  modes: {
    mode: RetrievalMode;
    questions: number;
    avg_latency_ms: number | null;
    p95_latency_ms: number | null;
    avg_retrieval_ms: number | null;
    avg_generation_ms: number | null;
    avg_sources: number | null;
    helpful_rate: number | null;
  }[];
  operations: { operation: string; requests: number; input_tokens: number; output_tokens: number; avg_latency_ms: number | null }[];
  models: { model: string; requests: number; tokens: number }[];
  ingestion: {
    by_type: { file_type: string; documents: number; processed: number; avg_processing_ms: number | null }[];
    failures: { document_id: string; filename: string; stage: string; error: string | null; at: string | null }[];
  };
  top_documents: { document_id: string; filename: string; citations: number; retrievals: number }[];
}

export const api = {
  health: () => apiFetch<HealthReport>("/health/dependencies"),

  auth: {
    me: () => apiFetch<MeResponse>("/auth/me"),
    login: (email: string, password: string, rememberMe = false) =>
      apiFetch<AuthResponse>("/auth/login", { method: "POST", body: json({ email, password, remember_me: rememberMe }) }),
    register: (full_name: string, email: string, password: string) =>
      apiFetch<AuthResponse>("/auth/register", {
        method: "POST",
        body: json({ full_name, email, password }),
      }),
    logout: () => apiFetch<void>("/auth/logout", { method: "POST" }),
    updateProfile: (full_name: string) =>
      apiFetch<User>("/auth/me", { method: "PATCH", body: json({ full_name }) }),
    changePassword: (current_password: string, new_password: string) =>
      apiFetch<AuthResponse>("/auth/change-password", {
        method: "POST",
        body: json({ current_password, new_password }),
      }),
  },

  orgs: {
    list: () => apiFetch<Organization[]>("/organizations"),
    get: (id: string) => apiFetch<Organization>(`/organizations/${id}`),
    create: (name: string) =>
      apiFetch<Organization>("/organizations", { method: "POST", body: json({ name }) }),
    update: (id: string, name: string) =>
      apiFetch<Organization>(`/organizations/${id}`, { method: "PATCH", body: json({ name }) }),
    remove: (id: string) => apiFetch<void>(`/organizations/${id}`, { method: "DELETE" }),

    members: (id: string) => apiFetch<Member[]>(`/organizations/${id}/members`),
    updateMemberRole: (id: string, userId: string, role: Role) =>
      apiFetch<Member>(`/organizations/${id}/members/${userId}`, {
        method: "PATCH",
        body: json({ role }),
      }),
    removeMember: (id: string, userId: string) =>
      apiFetch<void>(`/organizations/${id}/members/${userId}`, { method: "DELETE" }),

    invitations: (id: string) => apiFetch<Invitation[]>(`/organizations/${id}/invitations`),
    invite: (id: string, email: string, role: Role) =>
      apiFetch<InvitationCreated>(`/organizations/${id}/invitations`, {
        method: "POST",
        body: json({ email, role }),
      }),
    regenerateInvitation: (id: string, invitationId: string) =>
      apiFetch<InvitationCreated>(`/organizations/${id}/invitations/${invitationId}/regenerate`, {
        method: "POST",
      }),
    revokeInvitation: (id: string, invitationId: string) =>
      apiFetch<void>(`/organizations/${id}/invitations/${invitationId}`, { method: "DELETE" }),

    activity: (id: string, params: { workspace_id?: string; before?: string; limit?: number } = {}) => {
      const qs = new URLSearchParams();
      if (params.workspace_id) qs.set("workspace_id", params.workspace_id);
      if (params.before) qs.set("before", params.before);
      if (params.limit) qs.set("limit", String(params.limit));
      const suffix = qs.toString() ? `?${qs}` : "";
      return apiFetch<ActivityEvent[]>(`/organizations/${id}/activity${suffix}`);
    },
  },

  workspaces: {
    list: (orgId: string) => apiFetch<Workspace[]>(`/organizations/${orgId}/workspaces`),
    create: (orgId: string, input: WorkspaceInput) =>
      apiFetch<Workspace>(`/organizations/${orgId}/workspaces`, {
        method: "POST",
        body: json(input),
      }),
    update: (orgId: string, wsId: string, input: Partial<WorkspaceInput>) =>
      apiFetch<Workspace>(`/organizations/${orgId}/workspaces/${wsId}`, {
        method: "PATCH",
        body: json(input),
      }),
    remove: (orgId: string, wsId: string) =>
      apiFetch<void>(`/organizations/${orgId}/workspaces/${wsId}`, { method: "DELETE" }),
    members: (orgId: string, wsId: string) =>
      apiFetch<WorkspaceMember[]>(`/organizations/${orgId}/workspaces/${wsId}/members`),
    grant: (orgId: string, wsId: string, userId: string, role: "editor" | "viewer") =>
      apiFetch<WorkspaceMember>(`/organizations/${orgId}/workspaces/${wsId}/members/${userId}`, {
        method: "PUT",
        body: json({ role }),
      }),
    revoke: (orgId: string, wsId: string, userId: string) =>
      apiFetch<void>(`/organizations/${orgId}/workspaces/${wsId}/members/${userId}`, {
        method: "DELETE",
      }),
  },

  invitations: {
    preview: (token: string) => apiFetch<InvitationPreview>(`/invitations/${token}`),
    accept: (token: string) =>
      apiFetch<Membership>(`/invitations/${token}/accept`, { method: "POST" }),
  },

  documents: {
    base: (orgId: string, wsId: string) => `/organizations/${orgId}/workspaces/${wsId}/documents`,
    list: (orgId: string, wsId: string, filters: DocumentFilters = {}) => {
      const qs = new URLSearchParams();
      Object.entries(filters).forEach(([k, v]) => v && qs.set(k, v));
      const suffix = qs.toString() ? `?${qs}` : "";
      return apiFetch<DocumentItem[]>(`${api.documents.base(orgId, wsId)}${suffix}`);
    },
    stats: (orgId: string, wsId: string) =>
      apiFetch<DocumentStats>(`${api.documents.base(orgId, wsId)}/stats`),
    get: (orgId: string, wsId: string, docId: string) =>
      apiFetch<DocumentDetail>(`${api.documents.base(orgId, wsId)}/${docId}`),
    chunks: (orgId: string, wsId: string, docId: string, offset = 0, limit = 50) =>
      apiFetch<ChunkPage>(`${api.documents.base(orgId, wsId)}/${docId}/chunks?offset=${offset}&limit=${limit}`),
    reprocess: (orgId: string, wsId: string, docId: string) =>
      apiFetch<DocumentItem>(`${api.documents.base(orgId, wsId)}/${docId}/reprocess`, { method: "POST" }),
    remove: (orgId: string, wsId: string, docId: string) =>
      apiFetch<void>(`${api.documents.base(orgId, wsId)}/${docId}`, { method: "DELETE" }),
    fileUrl: (orgId: string, wsId: string, docId: string) =>
      `${API_BASE}${api.documents.base(orgId, wsId)}/${docId}/file`,
    downloadUrl: (orgId: string, wsId: string, docId: string) =>
      `${API_BASE}${api.documents.base(orgId, wsId)}/${docId}/download`,
  },

  graph: {
    base: (orgId: string, wsId: string) => `/organizations/${orgId}/workspaces/${wsId}/graph`,
    stats: (orgId: string, wsId: string) => apiFetch<GraphStats>(`${api.graph.base(orgId, wsId)}/stats`),
    overview: (orgId: string, wsId: string, limit = 80) =>
      apiFetch<GraphData>(`${api.graph.base(orgId, wsId)}/overview?limit=${limit}`),
    search: (orgId: string, wsId: string, q: string) =>
      apiFetch<GraphNode[]>(`${api.graph.base(orgId, wsId)}/search?q=${encodeURIComponent(q)}&limit=12`),
    entity: (orgId: string, wsId: string, id: string) =>
      apiFetch<EntityDetail>(`${api.graph.base(orgId, wsId)}/entities/${id}`),
    neighborhood: (orgId: string, wsId: string, id: string, depth = 1) =>
      apiFetch<GraphData>(`${api.graph.base(orgId, wsId)}/entities/${id}/neighborhood?depth=${depth}&limit=40`),
    paths: (orgId: string, wsId: string, source: string, target: string, maxDepth = 5) =>
      apiFetch<{ paths: GraphPath[] }>(
        `${api.graph.base(orgId, wsId)}/paths?source=${source}&target=${target}&max_depth=${maxDepth}&limit=5`,
      ),
    relationship: (orgId: string, wsId: string, id: string) =>
      apiFetch<RelationshipDetail>(`${api.graph.base(orgId, wsId)}/relationships/${id}`),
  },

  chat: {
    base: (orgId: string, wsId: string) => `/organizations/${orgId}/workspaces/${wsId}/conversations`,
    list: (orgId: string, wsId: string) => apiFetch<Conversation[]>(api.chat.base(orgId, wsId)),
    create: (orgId: string, wsId: string, mode: RetrievalMode) =>
      apiFetch<Conversation>(api.chat.base(orgId, wsId), { method: "POST", body: json({ mode }) }),
    rename: (orgId: string, wsId: string, id: string, title: string) =>
      apiFetch<Conversation>(`${api.chat.base(orgId, wsId)}/${id}`, { method: "PATCH", body: json({ title }) }),
    remove: (orgId: string, wsId: string, id: string) =>
      apiFetch<void>(`${api.chat.base(orgId, wsId)}/${id}`, { method: "DELETE" }),
    messages: (orgId: string, wsId: string, id: string) =>
      apiFetch<ChatMessage[]>(`${api.chat.base(orgId, wsId)}/${id}/messages`),
    feedback: (orgId: string, wsId: string, convId: string, messageId: string, rating: -1 | 0 | 1) =>
      apiFetch<{ feedback: number | null }>(`${api.chat.base(orgId, wsId)}/${convId}/messages/${messageId}/feedback`, {
        method: "POST",
        body: json({ rating }),
      }),
    ask: (
      orgId: string,
      wsId: string,
      convId: string,
      body: { content: string; mode: RetrievalMode; settings?: Partial<RetrievalSettings> },
      handlers: StreamHandlers,
      signal?: AbortSignal,
    ) => streamEvents(`${api.chat.base(orgId, wsId)}/${convId}/messages`, body, handlers, signal),
    regenerate: (
      orgId: string,
      wsId: string,
      convId: string,
      messageId: string,
      body: { mode?: RetrievalMode; settings?: Partial<RetrievalSettings> },
      handlers: StreamHandlers,
      signal?: AbortSignal,
    ) => streamEvents(`${api.chat.base(orgId, wsId)}/${convId}/messages/${messageId}/regenerate`, body, handlers, signal),
  },

  lab: {
    base: (orgId: string, wsId: string) => `/organizations/${orgId}/workspaces/${wsId}/lab`,
    history: (orgId: string, wsId: string) => apiFetch<ComparisonSummary[]>(`${api.lab.base(orgId, wsId)}/comparisons`),
    get: (orgId: string, wsId: string, id: string) =>
      apiFetch<ComparisonSummary & { results: Record<string, ModeResult>; expected_answer: string | null; expected_document_ids: string[] }>(
        `${api.lab.base(orgId, wsId)}/comparisons/${id}`,
      ),
    remove: (orgId: string, wsId: string, id: string) =>
      apiFetch<void>(`${api.lab.base(orgId, wsId)}/comparisons/${id}`, { method: "DELETE" }),
    compare: async (
      orgId: string,
      wsId: string,
      body: {
        question: string;
        modes: RetrievalMode[];
        settings?: Partial<RetrievalSettings>;
        evaluate: boolean;
        expected_answer?: string | null;
        expected_document_ids?: string[];
        k?: number;
      },
      handlers: { onResult: (r: ModeResult) => void; onDone: (id: string) => void; onError: (m: string) => void },
      signal?: AbortSignal,
    ) => {
      // Reuses the SSE reader; lab events are "started", "result" and "done".
      const response = await fetch(`${API_BASE}${api.lab.base(orgId, wsId)}/compare`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      }).catch((e) => {
        if ((e as Error).name !== "AbortError") handlers.onError("Couldn’t reach the server.");
        return null;
      });
      if (!response) return;
      if (!response.ok || !response.body) {
        let detail: unknown;
        try {
          detail = await response.json();
        } catch {
          detail = undefined;
        }
        handlers.onError(messageFromDetail(detail, response.status));
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let split: number;
        while ((split = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const event = block.match(/^event: (.+)$/m)?.[1];
          const data = block.match(/^data: (.+)$/m)?.[1];
          if (!event || !data) continue;
          const payload = JSON.parse(data);
          if (event === "result") handlers.onResult(payload);
          else if (event === "done") handlers.onDone(payload.id);
        }
      }
    },
  },

  evaluation: {
    base: (orgId: string, wsId: string) => `/organizations/${orgId}/workspaces/${wsId}/evaluation`,
    datasets: (orgId: string, wsId: string) => apiFetch<EvalDataset[]>(`${api.evaluation.base(orgId, wsId)}/datasets`),
    createDataset: (orgId: string, wsId: string, name: string, description?: string) =>
      apiFetch<EvalDataset>(`${api.evaluation.base(orgId, wsId)}/datasets`, { method: "POST", body: json({ name, description }) }),
    createSample: (orgId: string, wsId: string) =>
      apiFetch<EvalDataset>(`${api.evaluation.base(orgId, wsId)}/datasets/sample`, { method: "POST" }),
    dataset: (orgId: string, wsId: string, id: string) =>
      apiFetch<EvalDataset & { questions: EvalQuestion[] }>(`${api.evaluation.base(orgId, wsId)}/datasets/${id}`),
    removeDataset: (orgId: string, wsId: string, id: string) =>
      apiFetch<void>(`${api.evaluation.base(orgId, wsId)}/datasets/${id}`, { method: "DELETE" }),
    addQuestion: (orgId: string, wsId: string, datasetId: string, q: Omit<EvalQuestion, "id">) =>
      apiFetch<EvalQuestion>(`${api.evaluation.base(orgId, wsId)}/datasets/${datasetId}/questions`, { method: "POST", body: json(q) }),
    updateQuestion: (orgId: string, wsId: string, datasetId: string, id: string, q: Omit<EvalQuestion, "id">) =>
      apiFetch<EvalQuestion>(`${api.evaluation.base(orgId, wsId)}/datasets/${datasetId}/questions/${id}`, { method: "PUT", body: json(q) }),
    removeQuestion: (orgId: string, wsId: string, datasetId: string, id: string) =>
      apiFetch<void>(`${api.evaluation.base(orgId, wsId)}/datasets/${datasetId}/questions/${id}`, { method: "DELETE" }),
    runs: (orgId: string, wsId: string) => apiFetch<EvalRun[]>(`${api.evaluation.base(orgId, wsId)}/runs`),
    run: (orgId: string, wsId: string, id: string) =>
      apiFetch<EvalRun & { results: EvalResult[] }>(`${api.evaluation.base(orgId, wsId)}/runs/${id}`),
    startRun: (orgId: string, wsId: string, body: { dataset_id: string; modes: RetrievalMode[]; k: number; use_judge: boolean; name?: string }) =>
      apiFetch<EvalRun>(`${api.evaluation.base(orgId, wsId)}/runs`, { method: "POST", body: json(body) }),
    removeRun: (orgId: string, wsId: string, id: string) =>
      apiFetch<void>(`${api.evaluation.base(orgId, wsId)}/runs/${id}`, { method: "DELETE" }),
    rate: (orgId: string, wsId: string, resultId: string, rating: number | null, note?: string | null) =>
      apiFetch<EvalResult>(`${api.evaluation.base(orgId, wsId)}/results/${resultId}`, { method: "PATCH", body: json({ rating, note }) }),
  },

  insights: {
    base: (orgId: string, wsId: string) => `/organizations/${orgId}/workspaces/${wsId}/insights`,
    vendors: (orgId: string, wsId: string) => apiFetch<VendorInsight[]>(`${api.insights.base(orgId, wsId)}/vendors`),
    contracts: (orgId: string, wsId: string) =>
      apiFetch<{ expiring_soon_days: number; contracts: ContractInsight[] }>(`${api.insights.base(orgId, wsId)}/contracts`),
    compliance: (orgId: string, wsId: string) => apiFetch<ComplianceInsight[]>(`${api.insights.base(orgId, wsId)}/compliance`),
    financials: (orgId: string, wsId: string) => apiFetch<FinancialInsight[]>(`${api.insights.base(orgId, wsId)}/financials`),
  },

  analytics: (orgId: string, wsId: string, days: number) =>
    apiFetch<WorkspaceAnalytics>(`/organizations/${orgId}/workspaces/${wsId}/analytics?days=${days}`),
};

/**
 * Upload one file with progress reporting. fetch() can't report upload
 * progress, so this uses XMLHttpRequest.
 */
export function uploadDocument(
  orgId: string,
  wsId: string,
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}${api.documents.base(orgId, wsId)}`);
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response as UploadResult);
      else reject(new ApiError(xhr.status, messageFromDetail(xhr.response, xhr.status), xhr.response));
    };
    xhr.onerror = () => reject(new ApiError(0, "Network error during upload."));
    xhr.onabort = () => reject(new ApiError(0, "Upload cancelled."));
    signal?.addEventListener("abort", () => xhr.abort());
    const form = new FormData();
    form.append("files", file);
    xhr.send(form);
  });
}
