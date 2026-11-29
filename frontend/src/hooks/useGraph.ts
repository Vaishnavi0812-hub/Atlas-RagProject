import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useWorkspaceIds } from "./useDocuments";

export const graphKeys = {
  all: (wsId: string) => ["workspace", wsId, "graph"] as const,
  stats: (wsId: string) => ["workspace", wsId, "graph", "stats"] as const,
  overview: (wsId: string, limit: number) => ["workspace", wsId, "graph", "overview", limit] as const,
  search: (wsId: string, q: string) => ["workspace", wsId, "graph", "search", q] as const,
  entity: (wsId: string, id: string) => ["workspace", wsId, "graph", "entity", id] as const,
  relationship: (wsId: string, id: string) => ["workspace", wsId, "graph", "relationship", id] as const,
};

export function useGraphStats() {
  const { orgId, wsId } = useWorkspaceIds();
  return useQuery({
    queryKey: graphKeys.stats(wsId ?? "none"),
    queryFn: () => api.graph.stats(orgId!, wsId!),
    enabled: !!orgId && !!wsId,
  });
}

export function useGraphOverview(limit: number) {
  const { orgId, wsId } = useWorkspaceIds();
  return useQuery({
    queryKey: graphKeys.overview(wsId ?? "none", limit),
    queryFn: () => api.graph.overview(orgId!, wsId!, limit),
    enabled: !!orgId && !!wsId,
    staleTime: 60_000,
  });
}

export function useEntitySearch(q: string) {
  const { orgId, wsId } = useWorkspaceIds();
  const term = q.trim();
  return useQuery({
    queryKey: graphKeys.search(wsId ?? "none", term.toLowerCase()),
    queryFn: () => api.graph.search(orgId!, wsId!, term),
    enabled: !!orgId && !!wsId && term.length >= 1,
    placeholderData: (prev) => prev,
  });
}

export function useEntity(id: string | null) {
  const { orgId, wsId } = useWorkspaceIds();
  return useQuery({
    queryKey: graphKeys.entity(wsId ?? "none", id ?? "none"),
    queryFn: () => api.graph.entity(orgId!, wsId!, id!),
    enabled: !!orgId && !!wsId && !!id,
  });
}

export function useRelationship(id: string | null) {
  const { orgId, wsId } = useWorkspaceIds();
  return useQuery({
    queryKey: graphKeys.relationship(wsId ?? "none", id ?? "none"),
    queryFn: () => api.graph.relationship(orgId!, wsId!, id!),
    enabled: !!orgId && !!wsId && !!id,
  });
}
