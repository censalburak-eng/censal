import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { supabase } from '../lib/supabase';
import {
  fetchRoomMessages,
  fetchPinnedListings,
  sendMessage,
  reservePinListing,
  updateMessage,
  deleteRoomMessage,
} from '../api/messagesApi';
import { RoomMessage, SendMessageInput, UpdateMessageInput, PinnedListing } from '../types/messages.types';
import { logger } from '../lib/logger';
import {
  getSyncTracker,
  mergeLatestPage,
  mergeOlderPage,
  removeById,
  sortByCreatedAt,
  upsertSorted,
} from '../lib/messageMerge';

const log = logger.scope('useMessages');

/** Oda mesajlarında tek seferde çekilen mesaj sayısı (ilk açılış ve her eski sayfa). */
export const ROOM_MESSAGES_PAGE_SIZE = 50;

/**
 * Realtime yedeği: kanal sessizce olay kaçırırsa (ör. sunucu tarafında silme olayı henüz
 * yayınlanmıyorsa) son sayfa bu aralıkla tazelenir. Uygulama arka plandayken çalışmaz
 * (focusManager AppState'e bağlı). Kopma/yeniden bağlanma ayrıca anında telafi edilir.
 */
const ROOM_MESSAGES_REFETCH_INTERVAL = 30_000;

const PLACEHOLDER_AUTHOR = 'Kullanıcı';
/** fetchRoomMessages'taki silinmiş yanıt önizlemesiyle aynı metin. */
const DELETED_REPLY_PREVIEW = { userName: 'Silinmiş Mesaj', body: 'Bu mesaj silinmiş' };

type AuthorProfile = {
  authorName: string;
  authorAvatar: string | null;
  isPhoneHidden: boolean;
  isVerified: boolean;
};

const authorProfileCache = new Map<string, AuthorProfile>();
const authorProfileInflight = new Map<string, Promise<AuthorProfile | null>>();

const roomAccessors = {
  getId: (m: RoomMessage) => m.id,
  getCreatedAt: (m: RoomMessage) => m.createdAt,
};

const isTempMessage = (m: RoomMessage) => m.id.startsWith('temp_');

const replySnippet = (m: RoomMessage) =>
  m.body || (m.type === 'image' ? '📷 Fotoğraf' : m.type === 'audio' ? '🎤 Ses' : '📍 Konum');

/** Profil sorgusu; aynı kullanıcı için eşzamanlı istekleri tek istekte birleştirir. */
const loadAuthorProfile = (userId: string): Promise<AuthorProfile | null> => {
  const cached = authorProfileCache.get(userId);
  if (cached) return Promise.resolve(cached);
  const inflight = authorProfileInflight.get(userId);
  if (inflight) return inflight;

  const request = (async () => {
    try {
      const { data: prof, error } = await supabase
        .from('profiles')
        .select('first_name, last_name, avatar_url, hide_phone, is_verified')
        .eq('id', userId)
        .maybeSingle();
      // Hata ya da satır yoksa yer tutucuyu önbelleğe ALMA: aksi halde kullanıcı oturum boyunca
      // "Kullanıcı" görünür. Mesaj yer tutucuyla kalır, sonraki yenilemede profil join'iyle düzelir.
      if (error || !prof) {
        if (error) log.warn(`[Profil] Yazar profili alınamadı, userId=${userId}:`, error.message);
        return null;
      }
      const profile: AuthorProfile = {
        authorName: prof.first_name
          ? `${prof.first_name} ${prof.last_name ?? ''}`.trim() || PLACEHOLDER_AUTHOR
          : PLACEHOLDER_AUTHOR,
        authorAvatar: prof.avatar_url ?? null,
        isPhoneHidden: typeof prof.hide_phone === 'boolean' ? prof.hide_phone : true,
        isVerified: (prof as { is_verified?: boolean }).is_verified === true,
      };
      authorProfileCache.set(userId, profile);
      return profile;
    } catch {
      return null;
    } finally {
      authorProfileInflight.delete(userId);
    }
  })();
  authorProfileInflight.set(userId, request);
  return request;
};

/** Listede aynı yazarın sunucudan gelmiş bir mesajı varsa profil bilgisini oradan al (sorgusuz). */
const profileFromList = (list: readonly RoomMessage[], userId: string): AuthorProfile | null => {
  const known = list.find((m) => m.userId === userId && !isTempMessage(m) && m.userName !== PLACEHOLDER_AUTHOR);
  if (!known) return null;
  return {
    authorName: known.userName,
    authorAvatar: known.userAvatarUrl ?? null,
    isPhoneHidden: known.isUserPhoneHidden ?? true,
    isVerified: known.isUserVerified === true,
  };
};

export const messageKeys = {
  all: ['messages'] as const,
  room: (roomId: number) => [...messageKeys.all, 'room', roomId] as const,
  pinned: (roomId: number) => [...messageKeys.all, 'pinned', roomId] as const,
};

const roomTracker = (roomId: number) => getSyncTracker(`room:${roomId}`);

/** Önbellekteki en eski sunucu mesajının id'si (liste createdAt'e göre artan sıralı). */
const oldestServerId = (list: readonly RoomMessage[] | undefined): string | null =>
  list?.find((m) => !isTempMessage(m))?.id ?? null;

export const useRoomMessages = (roomId: number) => {
  const queryClient = useQueryClient();
  // "Odanın başına ulaşıldı" bilgisi, o andaki en eski mesaj id'siyle birlikte saklanır.
  // Oda değişirse, önbellek sıfırlanırsa (ör. engel kaldırma) ya da en eski mesaj değişirse
  // bilgi kendiliğinden geçersizleşir ve hasMore yeniden true olur (efekt gerekmez).
  const [reachedStart, setReachedStart] = useState<{ roomId: number; oldestId: string | null } | null>(null);
  // Yükleme durumu da odaya bağlı: başka odanın süren isteği bu odayı kilitlemez.
  const [loadingMoreFor, setLoadingMoreFor] = useState<number | null>(null);
  const isLoadingMore = loadingMoreFor === roomId;
  const loadingMoreRef = useRef<number | null>(null);

  const query = useQuery({
    queryKey: messageKeys.room(roomId),
    queryFn: async () => {
      const startedAt = Date.now();
      const fresh = await fetchRoomMessages(roomId, ROOM_MESSAGES_PAGE_SIZE);
      const tracker = roomTracker(roomId);
      // Önbellek, istek bittiği andaki haliyle okunur: bu arada gelen realtime mesajları,
      // bekleyen gönderimler ve yüklenmiş eski sayfalar korunur.
      const merged = mergeLatestPage(
        queryClient.getQueryData<RoomMessage[]>(messageKeys.room(roomId)),
        fresh,
        {
          ...roomAccessors,
          pageSize: ROOM_MESSAGES_PAGE_SIZE,
          isProtected: (m) => isTempMessage(m) || tracker.arrivedSince(m.id, startedAt),
          isExcluded: (id) => tracker.isDeleted(id),
        }
      );
      if (fresh.length < ROOM_MESSAGES_PAGE_SIZE) {
        // Son sayfa bile dolmadıysa odanın bütün geçmişi elimizde
        setReachedStart({ roomId, oldestId: oldestServerId(merged) });
      }
      return merged;
    },
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    refetchOnMount: true,
    refetchInterval: ROOM_MESSAGES_REFETCH_INTERVAL,
  });

  const hasMore = !(
    reachedStart &&
    reachedStart.roomId === roomId &&
    reachedStart.oldestId === oldestServerId(query.data)
  );

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current === roomId || !hasMore) return;
    const key = messageKeys.room(roomId);
    const current = queryClient.getQueryData<RoomMessage[]>(key) ?? [];
    // Liste createdAt'e göre artan sıralı: ilk sunucu mesajı en eskidir
    const oldest = current.find((m) => !isTempMessage(m));
    if (!oldest?.createdAt) return;

    loadingMoreRef.current = roomId;
    setLoadingMoreFor(roomId);
    try {
      // En eskiyle AYNI zamanlı (sayfaya sığmamış) kardeşler atlanmasın diye sınır dahil istenir;
      // tekrar gelen mesajlar birleştirmede atılır.
      let older = await fetchRoomMessages(roomId, ROOM_MESSAGES_PAGE_SIZE, oldest.createdAt, true);
      const knownIds = new Set(current.map((m) => m.id));
      if (older.length >= ROOM_MESSAGES_PAGE_SIZE && older.every((m) => knownIds.has(m.id))) {
        // Çok nadir: sayfa boyutu kadar mesaj aynı zamanlı. Takılmamak için sınırı hariç tut.
        older = await fetchRoomMessages(roomId, ROOM_MESSAGES_PAGE_SIZE, oldest.createdAt);
      }
      const tracker = roomTracker(roomId);
      const next = queryClient.setQueryData<RoomMessage[]>(key, (old) =>
        old ? mergeOlderPage(old, older, { ...roomAccessors, isExcluded: (id) => tracker.isDeleted(id) }) : old
      );
      if (older.length < ROOM_MESSAGES_PAGE_SIZE) {
        setReachedStart({ roomId, oldestId: oldestServerId(next) });
      }
    } catch (err) {
      log.warn(`[loadMore] Eski mesajlar yüklenemedi, roomId=${roomId}:`, err);
    } finally {
      if (loadingMoreRef.current === roomId) loadingMoreRef.current = null;
      setLoadingMoreFor((cur) => (cur === roomId ? null : cur));
    }
  }, [roomId, queryClient, hasMore]);

  // Supabase Realtime — sadece aktif odanın kanalını dinle (PERFORMANCE_MOBILE 4.4 & RULES 4.2)
  useEffect(() => {
    if (!roomId) return;

    const key = messageKeys.room(roomId);
    const tracker = roomTracker(roomId);
    let disposed = false;

    // Kopma, yeniden bağlanma ve öne gelme olaylarını tek bir yenilemede birleştir.
    // İlk abonelikte süren ilk yükleme iptal edilmez (cancelRefetch: false); kopma/öne gelme
    // sonrasında ise eski anlık görüntüyle süren istek iptal edilip baştan alınır.
    let resyncTimer: ReturnType<typeof setTimeout> | null = null;
    let resyncCancelsInflight = false;
    let hasSubscribedOnce = false;
    const scheduleResync = (reason: string, cancelInflight: boolean) => {
      if (disposed) return;
      resyncCancelsInflight = resyncCancelsInflight || cancelInflight;
      if (resyncTimer) clearTimeout(resyncTimer);
      resyncTimer = setTimeout(() => {
        const cancelRefetch = resyncCancelsInflight;
        resyncTimer = null;
        resyncCancelsInflight = false;
        if (disposed) return;
        log.debug(`[Resync] roomId=${roomId} sebep=${reason} cancelRefetch=${cancelRefetch}`);
        queryClient.invalidateQueries({ queryKey: key }, { cancelRefetch });
      }, 300);
    };

    const removeMessage = (id: string) => {
      // Süren bir yenileme silinen mesajı geri getirmesin
      tracker.markDeleted(id);
      queryClient.setQueryData<RoomMessage[]>(key, (old) => (old ? removeById(old, id, roomAccessors.getId) : old));
    };

    const patchMessage = (id: string, patch: (m: RoomMessage) => RoomMessage) => {
      queryClient.setQueryData<RoomMessage[]>(key, (old) =>
        old ? old.map((m) => (m.id === id ? patch(m) : m)) : old
      );
    };

    const channelId = `room_messages_${roomId}_${Math.random().toString(36).substring(2, 8)}`;
    const channel = supabase
      .channel(channelId)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `city_id=eq.${roomId}`,
        },
        (payload) => {
          log.debug(`[Realtime] Yeni mesaj geldi, roomId=${roomId}:`, payload.new);
          const newMsg = payload.new as any;
          if (newMsg.is_deleted) return;
          const id = String(newMsg.id);
          tracker.markArrived(id);

          // Mesaj hiçbir sorguyu beklemeden hemen eklenir; eksik bilgi sonra yamanır.
          const currentList = queryClient.getQueryData<RoomMessage[]>(key) ?? [];
          const knownProfile =
            authorProfileCache.get(newMsg.user_id) ?? profileFromList(currentList, newMsg.user_id);
          if (knownProfile && !authorProfileCache.has(newMsg.user_id)) {
            authorProfileCache.set(newMsg.user_id, knownProfile);
          }

          const parent = newMsg.reply_to
            ? currentList.find((m) => m.id === String(newMsg.reply_to))
            : undefined;
          const replyToMessage = parent ? { userName: parent.userName, body: replySnippet(parent) } : null;

          const formatted: RoomMessage = {
            id,
            roomId: newMsg.city_id,
            userId: newMsg.user_id,
            userName: knownProfile?.authorName ?? PLACEHOLDER_AUTHOR,
            userAvatarUrl: knownProfile?.authorAvatar ?? null,
            isUserPhoneHidden: knownProfile?.isPhoneHidden ?? true,
            isUserVerified: knownProfile?.isVerified ?? false,
            type: newMsg.type ?? 'text',
            body: newMsg.body,
            mediaPath: newMsg.media_key,
            caption: newMsg.caption,
            lat: newMsg.lat,
            lng: newMsg.lng,
            replyToId: newMsg.reply_to,
            replyToMessage,
            durationSec: newMsg.duration_sec,
            isEdited: newMsg.is_edited ?? false,
            createdAt: newMsg.created_at,
          };

          // İlk yükleme hata verdiyse (veri yok, durum error) mesajla yeni liste kurma: aksi halde
          // sorgu başarılı görünür ve ErrorView/yeniden dene kaybolur. Yükleme sürerken eklenir;
          // birleştirme onu korur.
          const insertIntoEmpty = queryClient.getQueryState(key)?.status !== 'error';

          let matchedOwnTemp = false;
          queryClient.setQueryData<RoomMessage[]>(key, (existing) => {
            if (!existing && !insertIntoEmpty) return existing;
            const old = existing ?? [];
            if (old.some((m) => m.id === id)) return old;

            // Kendi optimistic mesajımız ise id'sini güncelle ve replyToMessage'ı koru
            const tempMatch = old.find(
              (m) => isTempMessage(m) && m.userId === newMsg.user_id && m.body === newMsg.body
            );
            if (tempMatch) {
              matchedOwnTemp = true;
              return sortByCreatedAt(
                old.map((m) =>
                  m.id === tempMatch.id
                    ? {
                        ...m,
                        id,
                        createdAt: newMsg.created_at,
                        replyToMessage: m.replyToMessage ?? replyToMessage,
                      }
                    : m
                ),
                roomAccessors.getCreatedAt
              );
            }
            return upsertSorted(old, formatted, roomAccessors);
          });
          if (matchedOwnTemp) return;

          if (!knownProfile) {
            loadAuthorProfile(newMsg.user_id).then((profile) => {
              if (!profile || disposed) return;
              patchMessage(id, (m) => ({
                ...m,
                userName: profile.authorName,
                userAvatarUrl: profile.authorAvatar,
                isUserPhoneHidden: profile.isPhoneHidden,
                isUserVerified: profile.isVerified,
              }));
            });
          }

          if (newMsg.reply_to && !parent) {
            (async () => {
              try {
                const { data: parentRow, error: parentError } = await supabase
                  .from('messages')
                  .select('id, body, type, user_id, profiles:user_id(first_name, last_name)')
                  .eq('id', newMsg.reply_to)
                  .eq('is_deleted', false)
                  .maybeSingle();
                if (disposed || parentError) return;
                if (!parentRow) {
                  // REST yoluyla (fetchRoomMessages) tutarlı: yanıtlanan mesaj silinmiş/bulunamamış
                  patchMessage(id, (m) =>
                    m.replyToMessage ? m : { ...m, replyToMessage: DELETED_REPLY_PREVIEW }
                  );
                  return;
                }
                const pProf = (parentRow as any).profiles;
                const pName = pProf
                  ? `${pProf.first_name ?? ''} ${pProf.last_name ?? ''}`.trim() || PLACEHOLDER_AUTHOR
                  : PLACEHOLDER_AUTHOR;
                let pSnippet = parentRow.body;
                if (parentRow.type === 'image') pSnippet = '📷 Fotoğraf';
                else if (parentRow.type === 'audio') pSnippet = '🎤 Ses';
                else if (parentRow.type === 'location') pSnippet = '📍 Konum';
                patchMessage(id, (m) =>
                  m.replyToMessage ? m : { ...m, replyToMessage: { userName: pName, body: pSnippet || '' } }
                );
              } catch {}
            })();
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'messages',
          filter: `city_id=eq.${roomId}`,
        },
        (payload) => {
          log.debug(`[Realtime] Mesaj güncellendi, roomId=${roomId}:`, payload.new);
          const updatedMsg = payload.new as any;
          const id = String(updatedMsg.id);
          if (updatedMsg.is_deleted) {
            removeMessage(id);
            return;
          }
          patchMessage(id, (m) => ({
            ...m,
            body: updatedMsg.body ?? m.body,
            // Olayda gelmeyen alan (değişmeyen TOAST'lı sütun) mevcut değeri silmesin
            caption: updatedMsg.caption !== undefined ? updatedMsg.caption : m.caption,
            isEdited: updatedMsg.is_edited ?? m.isEdited,
          }));
        }
      )
      // DELETE olayları Postgres sınırlaması nedeniyle filtrelenemez: tabloyu filtresiz dinleyip
      // id bu odanın önbelleğinde varsa çıkarıyoruz (RLS'li tabloda payload.old sadece id içerir).
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'messages',
        },
        (payload) => {
          const rawId = (payload.old as any)?.id;
          if (rawId == null) return;
          log.debug(`[Realtime] Mesaj silindi (DELETE), id=${rawId}`);
          removeMessage(String(rawId));
        }
      )
      .subscribe((status, err) => {
        if (disposed) return;
        log.info(`[Realtime] room_messages_${roomId} durumu: ${status}`);
        if (err) log.error(`[Realtime] Abone HATASI:`, err.message);
        if (status === 'SUBSCRIBED') {
          // İlk abonelikte ve her yeniden bağlanmada aradaki boşluğu kapat:
          // abonelik kurulmadan / bağlantı kopukken yazılan mesajlar realtime ile gelmez.
          scheduleResync(hasSubscribedOnce ? 'resubscribed' : 'subscribed', hasSubscribedOnce);
          hasSubscribedOnce = true;
        }
      });

    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        scheduleResync('app-active', true);
      }
    });

    return () => {
      disposed = true;
      if (resyncTimer) clearTimeout(resyncTimer);
      appStateSub.remove();
      log.debug(`Kanal kaldırılıyor: ${channelId}`);
      supabase.removeChannel(channel);
    };
  }, [roomId, queryClient]);

  return { ...query, loadMore, hasMore, isLoadingMore };
};

export const usePinnedListings = (roomId: number) => {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: messageKeys.pinned(roomId),
    queryFn: () => fetchPinnedListings(roomId),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnMount: false,
    placeholderData: (prev) => prev,
  });

  // pinned_listings tablosu için anlık Realtime dinleyici
  useEffect(() => {
    if (!roomId) return;

    const channelId = `pinned_listings_${roomId}_${Math.random().toString(36).substring(2, 8)}`;
    const channel = supabase
      .channel(channelId)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'pinned_listings',
          filter: `city_id=eq.${roomId}`,
        },
        (payload) => {
          log.debug(`[Realtime] Sabit ilanlar değişti, roomId=${roomId}:`, payload.eventType);
          if (payload.eventType === 'INSERT') {
            const newPinId = String((payload.new as any)?.id);
            const current = queryClient.getQueryData<PinnedListing[]>(messageKeys.pinned(roomId)) ?? [];
            if (current.some((p) => p.id === newPinId)) {
              return; // Kendimiz mutation onSuccess'te ekledik, mükerrer refetch yapma
            }
          }
          queryClient.invalidateQueries({ queryKey: messageKeys.pinned(roomId) });
        }
      )
      .subscribe((status) => {
        log.info(`[Realtime] pinned_listings_${roomId} durumu: ${status}`);
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [roomId, queryClient]);

  return query;
};

// Not: Aşağıdaki mutasyonlar bilerek cancelQueries çağırmaz. queryFn sonucu önbellekle
// birleştirildiği için devam eden bir yenileme optimistic değişikliği ezmez; iptal etmek ise
// kopma/öne gelme telafi yenilemesini öldürüyordu.

export const useSendMessage = (roomId: number) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      userId,
      userName,
      userAvatarUrl,
      input,
    }: {
      userId: string;
      userName: string;
      userAvatarUrl?: string | null;
      input: SendMessageInput;
    }) => sendMessage(userId, userName, input, userAvatarUrl),
    // Optimistic Update
    onMutate: ({ userId, userName, userAvatarUrl, input }) => {
      const currentMessages = queryClient.getQueryData<RoomMessage[]>(messageKeys.room(roomId));

      let replyToMessage: { userName: string; body: string } | null = input.replyToMessage ?? null;
      if (!replyToMessage && input.replyToId && currentMessages) {
        const parent = currentMessages.find((m) => m.id === input.replyToId);
        if (parent) {
          replyToMessage = { userName: parent.userName, body: replySnippet(parent) };
        }
      }

      input.replyToMessage = replyToMessage;

      const tempId = `temp_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      const optimisticMessage: RoomMessage = {
        id: tempId,
        roomId: input.roomId,
        userId,
        userName,
        userAvatarUrl: userAvatarUrl ?? null,
        isUserPhoneHidden: false,
        type: input.type,
        body: input.body,
        mediaPath: input.mediaPath,
        caption: input.caption,
        lat: input.lat,
        lng: input.lng,
        replyToId: input.replyToId,
        replyToMessage,
        durationSec: input.durationSec,
        createdAt: new Date().toISOString(),
      };

      queryClient.setQueryData<RoomMessage[]>(
        messageKeys.room(roomId),
        (old = []) => [...old, optimisticMessage]
      );

      return { tempId };
    },
    onError: (err, _, context) => {
      log.error('[useSendMessage] HATA, geçici mesaj kaldırılıyor:', err);
      // Sadece kendi geçici mesajımızı çıkar; bu arada gelen diğer mesajlara dokunma
      if (context?.tempId) {
        queryClient.setQueryData<RoomMessage[]>(messageKeys.room(roomId), (old) =>
          old ? removeById(old, context.tempId, roomAccessors.getId) : old
        );
      }
    },
    onSuccess: (savedMessage, { input }, context) => {
      roomTracker(roomId).markArrived(savedMessage.id);
      queryClient.setQueryData<RoomMessage[]>(
        messageKeys.room(roomId),
        (old = []) => {
          const existingTemp = old.find((m) => m.id === context?.tempId);
          const existingReal = old.find((m) => m.id === savedMessage.id);
          const replyToMessage =
            savedMessage.replyToMessage ??
            existingReal?.replyToMessage ??
            existingTemp?.replyToMessage ??
            input.replyToMessage ??
            null;
          const merged: RoomMessage = { ...savedMessage, replyToMessage };
          // Geçiciyi çıkar, gerçek mesajı (realtime önce eklediyse yerinde) createdAt sırasına koy
          const withoutTemp = context?.tempId
            ? removeById(old, context.tempId, roomAccessors.getId)
            : old;
          return upsertSorted(withoutTemp, merged, roomAccessors);
        }
      );
    },
  });
};

export const usePinMessage = (roomId: number) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ message }: { message: RoomMessage }) =>
      reservePinListing(message.id, roomId),
    onSuccess: (data, { message }) => {
      const newPinned: PinnedListing = {
        id: String(data.pin_id),
        roomId,
        messageId: message.id,
        userId: message.userId,
        userName: message.userName,
        userPhone: undefined,
        isPhoneHidden: message.isUserPhoneHidden,
        avatarUrl: null,
        body: message.body,
        type: message.type,
        mediaPath: message.mediaPath,
        caption: message.caption,
        startsAt: data.starts_at,
        expiresAt: data.expires_at,
      };

      queryClient.setQueryData<PinnedListing[]>(
        messageKeys.pinned(roomId),
        (old = []) => {
          if (old.some((p) => p.id === newPinned.id || p.messageId === message.id)) {
            return old;
          }
          return [newPinned, ...old];
        }
      );
    },
  });
};

export const useDeleteMessage = (roomId: number) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (messageId: string) => deleteRoomMessage(messageId),
    onMutate: (messageId) => {
      // Devam eden bir yenileme silinen mesajı geri getirmesin
      roomTracker(roomId).markDeleted(messageId);
      const removed = queryClient
        .getQueryData<RoomMessage[]>(messageKeys.room(roomId))
        ?.find((m) => m.id === messageId);
      queryClient.setQueryData<RoomMessage[]>(messageKeys.room(roomId), (old) =>
        old ? removeById(old, messageId, roomAccessors.getId) : old
      );
      return { removed };
    },
    onError: (_err, messageId, context) => {
      // Sadece silinen mesajı geri koy
      roomTracker(roomId).unmarkDeleted(messageId);
      const removed = context?.removed;
      if (removed) {
        queryClient.setQueryData<RoomMessage[]>(messageKeys.room(roomId), (old = []) =>
          upsertSorted(old, removed, roomAccessors)
        );
      }
    },
  });
};

export const useEditMessage = (roomId: number) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: UpdateMessageInput) => updateMessage(input),
    onMutate: (input) => {
      const previous = queryClient
        .getQueryData<RoomMessage[]>(messageKeys.room(roomId))
        ?.find((m) => m.id === input.messageId);
      queryClient.setQueryData<RoomMessage[]>(
        messageKeys.room(roomId),
        (old) =>
          old?.map((m) =>
            m.id === input.messageId
              ? {
                ...m,
                body: input.body ?? m.body,
                caption: input.caption ?? m.caption,
                isEdited: true,
              }
              : m
          )
      );
      return { previous };
    },
    onError: (_err, input, context) => {
      // Sadece düzenlenen mesajın eski metnini geri koy
      const previous = context?.previous;
      if (!previous) return;
      queryClient.setQueryData<RoomMessage[]>(messageKeys.room(roomId), (old) =>
        old?.map((m) =>
          m.id === input.messageId
            ? { ...m, body: previous.body, caption: previous.caption, isEdited: previous.isEdited }
            : m
        )
      );
    },
    onSuccess: () => {
      // Düzenleme sırasında başlamış bir yenileme eski metni getirmiş olabilir
      queryClient.invalidateQueries({ queryKey: messageKeys.room(roomId) });
    },
  });
};
