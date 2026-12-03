import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { supabase } from '../lib/supabase';
import { logger } from '../lib/logger';
import {
  getSyncTracker,
  mergeLatestPage,
  mergeOlderPage,
  removeById,
  sortByCreatedAt,
  upsertSorted,
} from '../lib/messageMerge';
import {
  blockUser,
  unblockUser,
  fetchBlockedUsers,
  getOrCreateConversation,
  fetchConversations,
  fetchConversationById,
  fetchDirectMessages,
  sendDirectMessage,
  markDirectMessageRead,
  clearConversation,
  deleteDirectMessage,
  deleteConversation,
} from '../api/directMessagesApi';
import { DirectMessage, SendDirectMessageInput, Conversation } from '../types/directMessages.types';

const log = logger.scope('useDirectMessages');

/** DM'de tek seferde çekilen mesaj sayısı (ilk açılış ve her eski sayfa). */
export const DM_PAGE_SIZE = 50;

/** Realtime yedeği; ayrıntı için useMessages.ts'deki ROOM_MESSAGES_REFETCH_INTERVAL notuna bakın. */
const DM_REFETCH_INTERVAL = 30_000;

const dmAccessors = {
  getId: (m: DirectMessage) => m.id,
  getCreatedAt: (m: DirectMessage) => m.created_at,
};

const isOptimisticDm = (m: DirectMessage) => m.id.startsWith('optimistic_');

const dmTracker = (conversationId: string) => getSyncTracker(`dm:${conversationId}`);

const dmSnippet = (m: DirectMessage) => {
  if (m.type === 'image') return '📷 Fotoğraf';
  if (m.type === 'audio') return '🎤 Ses';
  if (m.type === 'location') return '📍 Konum';
  return m.body || '';
};

/** Realtime satırını (id/reply_to sayı olabilir) uygulamanın DirectMessage biçimine çevirir. */
const normalizeDmRow = (row: any): Omit<DirectMessage, 'replyToMessage'> => ({
  id: String(row.id),
  conversation_id: row.conversation_id,
  sender_id: row.sender_id,
  type: row.type ?? 'text',
  body: row.body ?? '',
  media_key: row.media_key ?? null,
  duration_sec: row.duration_sec ?? null,
  lat: row.lat ?? null,
  lng: row.lng ?? null,
  is_deleted: row.is_deleted ?? false,
  read_at: row.read_at ?? null,
  created_at: row.created_at,
  reply_to: row.reply_to != null ? String(row.reply_to) : null,
});

export const dmKeys = {
  all: ['direct_messages'] as const,
  conversations: (userId?: string) => [...dmKeys.all, 'conversations', userId] as const,
  conversation: (conversationId: string) => [...dmKeys.all, 'conversation', conversationId] as const,
  messages: (conversationId: string) => [...dmKeys.all, 'messages', conversationId] as const,
  blocked: ['blocked_users'] as const,
};

// 1. ENGELLEME HOOKLARI
export const useBlockedUsers = () => {
  return useQuery({
    queryKey: dmKeys.blocked,
    queryFn: fetchBlockedUsers,
    placeholderData: (prev) => prev,
    staleTime: 30_000,
    gcTime: 10 * 60_000,
  });
};

export const useBlockUser = () => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (blockedId: string) => blockUser(blockedId),
    onSuccess: (_data, blockedId) => {
      // Oda önbelleği yenilemede eski sayfaları koruduğu için engellenen kişinin daha önce
      // yüklenmiş mesajlarını önbellekten de süz (sunucu RLS'i sadece yeni çekilenleri süzer).
      qc.setQueriesData<{ userId: string }[]>({ queryKey: ['messages', 'room'] }, (old) =>
        Array.isArray(old) ? old.filter((m) => m.userId !== blockedId) : old
      );
      qc.invalidateQueries({ queryKey: dmKeys.blocked });
      qc.invalidateQueries({ queryKey: ['messages'] }); // Oda mesajları da filtrelensin
      qc.invalidateQueries({ queryKey: dmKeys.all });
    },
  });
};

export const useUnblockUser = () => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (blockedId: string) => unblockUser(blockedId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: dmKeys.blocked });
      // Yüklenmiş eski oda sayfalarında engeli kalkan kişinin mesajları yok; birleştirme onları
      // geri getirmeyeceği için oda önbelleğini sıfırla (açık oda baştan yüklenir).
      qc.resetQueries({ queryKey: ['messages', 'room'] });
      qc.invalidateQueries({ queryKey: ['messages'] });
      qc.invalidateQueries({ queryKey: dmKeys.all });
    },
  });
};

// 2. KONUŞMALAR LİSTESİ
export const useConversations = (userId?: string) => {
  return useQuery({
    queryKey: dmKeys.conversations(userId),
    queryFn: () => (userId ? fetchConversations(userId) : []),
    enabled: !!userId,
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
};

export const useConversation = (conversationId: string, userId?: string) => {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: dmKeys.conversation(conversationId),
    queryFn: () => (userId ? fetchConversationById(conversationId, userId) : null),
    enabled: !!userId && !!conversationId,
    initialData: () => {
      const all = queryClient.getQueryData<readonly Conversation[]>(dmKeys.conversations(userId));
      return all?.find((c) => c.id === conversationId);
    },
    staleTime: 5 * 60_000,
  });
};

// Realtime aboneliği — gelen mesaj ve konuşma güncellemelerinde debounced yeniler
export const useConversationsRealtime = (userId?: string) => {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!userId) return;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const debouncedInvalidate = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: dmKeys.conversations(userId) });
      }, 1000);
    };

    const channelName = `user_conv_${userId}_${Math.random().toString(36).substring(2, 8)}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'direct_messages',
        },
        debouncedInvalidate
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'conversations',
        },
        debouncedInvalidate
      )
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [userId, queryClient]);
};

export const useStartConversation = () => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (otherUserId: string) => getOrCreateConversation(otherUserId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: dmKeys.all });
    },
  });
};

// 3. DOĞRUDAN MESAJLAR & REALTIME
export const useDirectMessages = (conversationId: string, currentUserId?: string) => {
  const queryClient = useQueryClient();
  // hasMore sohbet bazında tutulur; sohbet değişince efekt gerekmeden varsayılana (true) döner
  const [hasMoreState, setHasMoreState] = useState<{ conversationId: string; value: boolean }>({
    conversationId,
    value: true,
  });
  const hasMore = hasMoreState.conversationId === conversationId ? hasMoreState.value : true;
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);

  const query = useQuery({
    queryKey: dmKeys.messages(conversationId),
    queryFn: async () => {
      const startedAt = Date.now();
      const fresh = await fetchDirectMessages(conversationId, currentUserId, DM_PAGE_SIZE);
      if (fresh.length < DM_PAGE_SIZE) {
        setHasMoreState({ conversationId, value: false });
      }
      const tracker = dmTracker(conversationId);
      // Yüklenmiş eski sayfalar, bekleyen gönderimler ve istek sürerken gelenler korunur
      return mergeLatestPage(
        queryClient.getQueryData<DirectMessage[]>(dmKeys.messages(conversationId)),
        fresh,
        {
          ...dmAccessors,
          pageSize: DM_PAGE_SIZE,
          isProtected: (m) => isOptimisticDm(m) || tracker.arrivedSince(m.id, startedAt),
          isExcluded: (id) => tracker.isDeleted(id),
        }
      );
    },
    enabled: !!conversationId,
    staleTime: 30_000,
    refetchInterval: DM_REFETCH_INTERVAL,
  });

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore || !conversationId) return;
    const current = queryClient.getQueryData<DirectMessage[]>(dmKeys.messages(conversationId)) ?? [];
    const oldest = current.find((m) => !isOptimisticDm(m));
    if (!oldest?.created_at) return;

    loadingMoreRef.current = true;
    setIsLoadingMore(true);
    try {
      const older = await fetchDirectMessages(conversationId, currentUserId, DM_PAGE_SIZE, oldest.created_at);
      if (older.length < DM_PAGE_SIZE) {
        setHasMoreState({ conversationId, value: false });
      }
      if (older.length > 0) {
        const tracker = dmTracker(conversationId);
        queryClient.setQueryData<DirectMessage[]>(dmKeys.messages(conversationId), (old) =>
          mergeOlderPage(old, older, { ...dmAccessors, isExcluded: (id) => tracker.isDeleted(id) })
        );
      }
    } catch (err) {
      log.warn(`[loadMore] Eski DM'ler yüklenemedi, conversationId=${conversationId}:`, err);
    } finally {
      loadingMoreRef.current = false;
      setIsLoadingMore(false);
    }
  }, [conversationId, currentUserId, queryClient, hasMore]);

  // Mesajlar yüklendiğinde okunmamış mesajları okundu olarak işaretle
  useEffect(() => {
    if (!conversationId || !currentUserId || !query.data || query.data.length === 0) return;
    const hasUnread = query.data.some(
      (m) => m.sender_id !== currentUserId && !m.read_at
    );
    if (hasUnread) {
      markDirectMessageRead(conversationId, currentUserId).then(() => {
        queryClient.invalidateQueries({ queryKey: dmKeys.conversations(currentUserId) });
      });
    }
  }, [conversationId, currentUserId, query.data, queryClient]);

  // Realtime Aboneliği
  useEffect(() => {
    if (!conversationId) return;

    const key = dmKeys.messages(conversationId);
    const tracker = dmTracker(conversationId);
    let disposed = false;

    // Kopma, yeniden bağlanma ve öne gelme olaylarını tek bir yenilemede birleştir
    let resyncTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleResync = (reason: string) => {
      if (disposed) return;
      if (resyncTimer) clearTimeout(resyncTimer);
      resyncTimer = setTimeout(() => {
        resyncTimer = null;
        if (disposed) return;
        log.debug(`[Resync] conversationId=${conversationId} sebep=${reason}`);
        queryClient.invalidateQueries({ queryKey: key });
      }, 300);
    };

    /** Mesaj önbellekteyse çıkarır; çıkardıysa true döner. */
    const removeMessage = (id: string): boolean => {
      let removed = false;
      queryClient.setQueryData<DirectMessage[]>(key, (old) => {
        if (!old || !old.some((m) => m.id === id)) return old;
        removed = true;
        return removeById(old, id, dmAccessors.getId);
      });
      return removed;
    };

    const channelId = `dm_${conversationId}_${Math.random().toString(36).substring(2, 8)}`;
    const channel = supabase
      .channel(channelId)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'direct_messages',
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const newDm = normalizeDmRow(payload.new);
          if (newDm.is_deleted) return;
          tracker.markArrived(newDm.id);

          queryClient.setQueryData<DirectMessage[]>(key, (old = []) => {
            if (old.some((m) => m.id === newDm.id)) return old;

            // Reply parent'ı mevcut mesaj listesinden anında çöz (sıfır gecikme)
            let replyToMessage: { id: string; userName: string; body: string } | null = null;
            if (newDm.reply_to) {
              const parent = old.find((m) => m.id === newDm.reply_to);
              if (parent) {
                replyToMessage = {
                  id: parent.id,
                  userName: parent.sender_id === currentUserId ? 'Sen' : 'İleti',
                  body: dmSnippet(parent),
                };
              }
            }

            // Kendi optimistic mesajımız ise id'sini güncelle
            const tempMatch = old.find(
              (m) => isOptimisticDm(m) && m.sender_id === newDm.sender_id && m.body === newDm.body
            );
            if (tempMatch) {
              return sortByCreatedAt(
                old.map((m) =>
                  m.id === tempMatch.id
                    ? { ...m, ...newDm, replyToMessage: m.replyToMessage ?? replyToMessage }
                    : m
                ),
                dmAccessors.getCreatedAt
              );
            }

            return upsertSorted(old, { ...newDm, replyToMessage }, dmAccessors);
          });

          // Karşı tarafın mesajıysa okundu işaretle
          if (currentUserId && newDm.sender_id !== currentUserId) {
            markDirectMessageRead(conversationId, currentUserId).then(() => {
              queryClient.invalidateQueries({ queryKey: dmKeys.conversations(currentUserId) });
            });
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'direct_messages',
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const updatedDm = normalizeDmRow(payload.new);
          if (updatedDm.is_deleted) {
            if (removeMessage(updatedDm.id)) {
              queryClient.invalidateQueries({ queryKey: [...dmKeys.all, 'conversations'] });
            }
            return;
          }
          queryClient.setQueryData<DirectMessage[]>(key, (old) =>
            old?.map((m) =>
              m.id === updatedDm.id ? { ...m, ...updatedDm, replyToMessage: m.replyToMessage } : m
            )
          );
        }
      )
      // DELETE olayları Postgres sınırlaması nedeniyle filtrelenemez: tabloyu filtresiz dinleyip
      // id bu sohbetin önbelleğinde varsa çıkarıyoruz (RLS'li tabloda payload.old sadece id içerir).
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'direct_messages',
        },
        (payload) => {
          const rawId = (payload.old as any)?.id;
          if (rawId == null) return;
          if (removeMessage(String(rawId))) {
            queryClient.invalidateQueries({ queryKey: [...dmKeys.all, 'conversations'] });
          }
        }
      )
      .subscribe((status, err) => {
        if (disposed) return;
        log.info(`[Realtime] dm_${conversationId} durumu: ${status}`);
        if (err) log.error('[Realtime] DM abone HATASI:', err.message);
        if (status === 'SUBSCRIBED') {
          // İlk abonelikte ve her yeniden bağlanmada aradaki boşluğu kapat
          scheduleResync('subscribed');
        }
      });

    // Uygulama öne gelince kaçırılmış mesajları çek (global refetchOnWindowFocus kapalı)
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        scheduleResync('app-active');
      }
    });

    return () => {
      disposed = true;
      if (resyncTimer) clearTimeout(resyncTimer);
      appStateSub.remove();
      supabase.removeChannel(channel);
    };
  }, [conversationId, currentUserId, queryClient]);

  return { ...query, loadMore, hasMore, isLoadingMore };
};

export const useSendDirectMessage = (conversationId: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ senderId, input }: { senderId: string; input: SendDirectMessageInput }) =>
      sendDirectMessage(senderId, input),
    // Optimistic Update
    // Bilerek cancelQueries yok: queryFn sonucu önbellekle birleştirildiği için devam eden
    // yenileme optimistic mesajı ezmez; iptal etmek ise telafi yenilemesini öldürüyordu.
    onMutate: ({ senderId, input }) => {
      const optimisticMsg: DirectMessage = {
        id: `optimistic_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
        conversation_id: conversationId,
        sender_id: senderId,
        type: input.type,
        body: input.body,
        media_key: input.mediaKey,
        duration_sec: input.durationSec,
        lat: input.lat,
        lng: input.lng,
        reply_to: input.replyTo ?? null,
        replyToMessage: input.replyToMessage ?? null,
        is_deleted: false,
        created_at: new Date().toISOString(),
      };

      const tempId = optimisticMsg.id;

      queryClient.setQueryData<DirectMessage[]>(
        dmKeys.messages(conversationId),
        (old = []) => [...old, optimisticMsg]
      );

      return { tempId };
    },
    onError: (_err, _vars, context) => {
      // Sadece kendi geçici mesajımızı çıkar; bu arada gelen diğer mesajlara dokunma
      if (context?.tempId) {
        queryClient.setQueryData<DirectMessage[]>(dmKeys.messages(conversationId), (old) =>
          old ? removeById(old, context.tempId, dmAccessors.getId) : old
        );
      }
    },
    onSuccess: (savedMsg, _vars, context) => {
      dmTracker(conversationId).markArrived(savedMsg.id);
      queryClient.setQueryData<DirectMessage[]>(
        dmKeys.messages(conversationId),
        (old = []) => {
          const temp = old.find((m) => m.id === context?.tempId);
          const withoutTemp = context?.tempId ? removeById(old, context.tempId, dmAccessors.getId) : old;
          const existing = withoutTemp.find((m) => m.id === savedMsg.id);
          if (existing) {
            // Realtime önce geldiyse onu koru ama önizlemeyi tamamla
            return withoutTemp.map((m) =>
              m.id === savedMsg.id ? { ...m, replyToMessage: savedMsg.replyToMessage ?? m.replyToMessage } : m
            );
          }
          return upsertSorted(
            withoutTemp,
            { ...savedMsg, replyToMessage: savedMsg.replyToMessage ?? temp?.replyToMessage ?? null },
            dmAccessors
          );
        }
      );
      // Konuşmalar listesinde bu konuşmanın son mesajını anında güncelle (mükerrer fetch tetiklemez)
      queryClient.setQueriesData<Conversation[]>(
        { queryKey: ['direct_messages', 'conversations'] },
        (old) => {
          if (!Array.isArray(old)) return old;
          return old.map((c) =>
            c.id === conversationId
              ? {
                ...c,
                last_message_at: savedMsg.created_at,
                lastMessageSnippet: savedMsg.body || (savedMsg.type === 'image' ? '📷 Fotoğraf' : savedMsg.type === 'audio' ? '🎤 Ses' : '📍 Konum'),
              }
              : c
          );
        }
      );
    },
  });
};

export const useDeleteDirectMessage = (conversationId: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (messageId: string) => deleteDirectMessage(messageId),
    onMutate: (messageId: string) => {
      // Devam eden bir yenileme silinen mesajı geri getirmesin
      dmTracker(conversationId).markDeleted(messageId);
      const removed = queryClient
        .getQueryData<DirectMessage[]>(dmKeys.messages(conversationId))
        ?.find((m) => m.id === messageId);

      queryClient.setQueryData<DirectMessage[]>(dmKeys.messages(conversationId), (old) =>
        old ? removeById(old, messageId, dmAccessors.getId) : old
      );

      return { removed };
    },
    onError: (_err, messageId, context) => {
      // Sadece silinen mesajı geri koy
      dmTracker(conversationId).unmarkDeleted(messageId);
      const removed = context?.removed;
      if (removed) {
        queryClient.setQueryData<DirectMessage[]>(dmKeys.messages(conversationId), (old = []) =>
          upsertSorted(old, removed, dmAccessors)
        );
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: dmKeys.messages(conversationId) });
      queryClient.invalidateQueries({ queryKey: [...dmKeys.all, 'conversations'] });
    },
  });
};

export const useClearConversation = (conversationId: string, currentUserId?: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => clearConversation(conversationId),
    onMutate: async () => {
      // Temizlemeden önce başlamış bir yenileme mesajları geri getirmesin diye iptal edilir;
      // onSettled'daki invalidate iptal edilen yenilemeyi yeniden tetikler.
      await queryClient.cancelQueries({ queryKey: dmKeys.messages(conversationId) });
      const previous = queryClient.getQueryData<DirectMessage[]>(dmKeys.messages(conversationId));
      queryClient.setQueryData<DirectMessage[]>(dmKeys.messages(conversationId), []);
      return { previous };
    },
    onError: (_err, _vars, context) => {
      // Eski listeyi geri koy ama bu arada gelen mesajları kaybetme
      const previous = context?.previous;
      if (previous) {
        queryClient.setQueryData<DirectMessage[]>(dmKeys.messages(conversationId), (current = []) =>
          mergeOlderPage(current, previous, dmAccessors)
        );
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: dmKeys.messages(conversationId) });
      queryClient.invalidateQueries({ queryKey: dmKeys.conversation(conversationId) });
      if (currentUserId) {
        queryClient.invalidateQueries({ queryKey: dmKeys.conversations(currentUserId) });
      }
    },
  });
};

export const useDeleteConversation = (currentUserId?: string) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (conversationId: string) => deleteConversation(conversationId),
    onMutate: async (conversationId: string) => {
      if (currentUserId) {
        await queryClient.cancelQueries({ queryKey: dmKeys.conversations(currentUserId) });
        const prevConversations = queryClient.getQueryData<Conversation[]>(dmKeys.conversations(currentUserId));
        queryClient.setQueryData<Conversation[]>(
          dmKeys.conversations(currentUserId),
          (old = []) => old.filter((c) => c.id !== conversationId)
        );
        return { prevConversations };
      }
      return {};
    },
    onError: (_err, _conversationId, context) => {
      if (currentUserId && context?.prevConversations) {
        queryClient.setQueryData(dmKeys.conversations(currentUserId), context.prevConversations);
      }
    },
    onSettled: (_data, _err, conversationId) => {
      queryClient.removeQueries({ queryKey: dmKeys.messages(conversationId) });
      queryClient.removeQueries({ queryKey: dmKeys.conversation(conversationId) });
      if (currentUserId) {
        queryClient.invalidateQueries({ queryKey: dmKeys.conversations(currentUserId) });
      }
    },
  });
};
