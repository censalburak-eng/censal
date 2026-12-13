import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { usersApi, USERS_PAGE_SIZE } from '@/api/usersApi';
import { toast } from 'sonner';

export const userKeys = {
  all: ['users'] as const,
  list: (search?: string) => [...userKeys.all, 'list', search ?? ''] as const,
  count: (search?: string) => [...userKeys.all, 'count', search ?? ''] as const,
};

// Gerçek toplam kullanıcı sayısı (listedeki satır sayısından bağımsız)
export function useUserCount(search?: string) {
  const query = useQuery({
    queryKey: userKeys.count(search),
    queryFn: () => usersApi.getUserCount(search),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  return { count: query.data, isLoading: query.isLoading };
}

export function useUsers(search?: string) {
  const queryClient = useQueryClient();

  const query = useInfiniteQuery({
    queryKey: userKeys.list(search),
    queryFn: ({ pageParam }) => usersApi.getUsers(search, pageParam, USERS_PAGE_SIZE),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.length < USERS_PAGE_SIZE ? undefined : allPages.length * USERS_PAGE_SIZE,
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  // Sayfalar arası kayma (bu arada yeni kayıt gelirse) aynı kişiyi iki kez göstermesin
  const users = (() => {
    const seen = new Set<string>();
    return (query.data?.pages ?? []).flat().filter((u) => (seen.has(u.id) ? false : (seen.add(u.id), true)));
  })();

  const toggleBanMutation = useMutation({
    mutationFn: ({ userId, isBanned, reason }: { userId: string; isBanned: boolean; reason?: string }) =>
      usersApi.toggleBan(userId, isBanned, reason),
    onSuccess: (_, { isBanned }) => {
      queryClient.invalidateQueries({ queryKey: userKeys.all });
      queryClient.invalidateQueries({ queryKey: ['admin_logs'] });
      toast.success(isBanned ? 'Kullanıcı banlandı' : 'Kullanıcı banı kaldırıldı');
    },
    onError: (err: Error) => {
      toast.error('Ban durumu değiştirilemedi: ' + err.message);
    },
  });

  const setVerifiedMutation = useMutation({
    mutationFn: ({ userId, verified }: { userId: string; verified: boolean }) =>
      usersApi.setVerified(userId, verified),
    onSuccess: (_, { verified }) => {
      queryClient.invalidateQueries({ queryKey: userKeys.all });
      queryClient.invalidateQueries({ queryKey: ['admin_logs'] });
      toast.success(verified ? 'Mavi tik verildi' : 'Mavi tik kaldırıldı');
    },
    onError: (err: Error) => {
      toast.error('Mavi tik değiştirilemedi. ' + err.message);
    },
  });

  const grantSubscriptionMutation = useMutation({
    mutationFn: ({
      userId,
      plan,
      durationDays,
    }: {
      userId: string;
      plan: 'monthly' | 'yearly';
      durationDays?: number;
    }) => usersApi.grantSubscription(userId, plan, durationDays),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: userKeys.all });
      toast.success('Abonelik başarıyla tanımlandı');
    },
    onError: (err: Error) => {
      toast.error('Abonelik tanımlanamadı: ' + err.message);
    },
  });

  const extendSubscriptionMutation = useMutation({
    mutationFn: ({
      subscriptionId,
      additionalDays,
    }: {
      subscriptionId: string;
      additionalDays: number;
    }) => usersApi.extendSubscription(subscriptionId, additionalDays),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: userKeys.all });
      toast.success('Abonelik süresi başarıyla uzatıldı');
    },
    onError: (err: Error) => {
      toast.error('Abonelik uzatılamadı: ' + err.message);
    },
  });

  const addAdminMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role?: string }) => usersApi.addAdmin(userId, role),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: userKeys.all });
      queryClient.invalidateQueries({ queryKey: ['admin_logs'] });
      toast.success('Yönetici (Admin) yetkisi başarıyla tanımlandı');
    },
    onError: (err: Error) => {
      toast.error('Admin yetkisi verilemedi: ' + err.message);
    },
  });

  const removeAdminMutation = useMutation({
    mutationFn: (userId: string) => usersApi.removeAdmin(userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: userKeys.all });
      queryClient.invalidateQueries({ queryKey: ['admin_logs'] });
      toast.success('Yönetici yetkisi kaldırıldı');
    },
    onError: (err: Error) => {
      toast.error('Admin yetkisi kaldırılamadı: ' + err.message);
    },
  });

  return {
    users,
    isLoading: query.isLoading,
    hasMore: Boolean(query.hasNextPage),
    loadMore: () => query.fetchNextPage(),
    isLoadingMore: query.isFetchingNextPage,
    isError: query.isError,
    error: query.error,
    toggleBan: toggleBanMutation.mutate,
    isTogglingBan: toggleBanMutation.isPending,
    setVerified: setVerifiedMutation.mutate,
    isSettingVerified: setVerifiedMutation.isPending,
    grantSubscription: grantSubscriptionMutation.mutate,
    isGranting: grantSubscriptionMutation.isPending,
    extendSubscription: extendSubscriptionMutation.mutate,
    isExtending: extendSubscriptionMutation.isPending,
    addAdmin: addAdminMutation.mutate,
    isAddingAdmin: addAdminMutation.isPending,
    removeAdmin: removeAdminMutation.mutate,
    isRemovingAdmin: removeAdminMutation.isPending,
  };
}
