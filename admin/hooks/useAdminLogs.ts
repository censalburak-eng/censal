import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { logsApi, type AdminLog } from "@/api/logsApi";

export const logKeys = {
  all: ["admin_logs"] as const,
  list: (limit: number) => [...logKeys.all, "list", limit] as const,
};

export function useAdminLogs(pageSize = 100) {
  const queryClient = useQueryClient();
  // Liste pageSize'lık adımlarla büyür ("Daha fazla yükle")
  const [limit, setLimit] = React.useState(pageSize);

  const query = useQuery({
    queryKey: logKeys.list(limit),
    queryFn: () => logsApi.getLogs(limit),
    placeholderData: (prev) => prev,
    refetchInterval: 15_000,
  });

  const logActionMutation = useMutation({
    mutationFn: logsApi.logAction,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: logKeys.all });
    },
  });

  const logs: AdminLog[] = query.data ?? [];

  return {
    logs,
    hasMore: logs.length >= limit,
    loadMore: () => setLimit((l) => l + pageSize),
    isLoadingMore: query.isFetching && logs.length < limit,
    isLoading: query.isLoading,
    isRefetching: query.isRefetching,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
    logAction: logActionMutation.mutate,
  };
}
