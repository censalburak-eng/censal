import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigationContainerRef, useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useQueryClient } from '@tanstack/react-query';
import { dmKeys } from './useDirectMessages';
import { messageKeys } from './useMessages';
import {
  registerForPushNotificationsAsync,
  savePushTokenToSupabase,
  handleNotificationNavigation,
} from '../lib/notifications';
import { logger } from '../lib/logger';
import { useI18n } from '../i18n';
import type { AppNotificationData } from '../types/notifications.types';

const log = logger.scope('useNotifications');

/**
 * @param canNavigate Bildirimden gelen yönlendirme yapılabilir mi: oturum ve profil yüklendi,
 *   kök Stack çiziliyor. false iken tıklanan bildirim beklemede tutulur.
 */
export function useNotifications(userId?: string | null, canNavigate = false) {
  const router = useRouter();
  const navigationRef = useNavigationContainerRef();
  const queryClient = useQueryClient();
  const { language } = useI18n();
  const notificationListener = useRef<Notifications.EventSubscription | null>(null);
  const responseListener = useRef<Notifications.EventSubscription | null>(null);

  // 1) Push Token Kaydı
  useEffect(() => {
    if (!userId) return;

    let isMounted = true;

    async function setupToken() {
      try {
        // Açılışta popup çıkarmadan sadece önceden izin verilmişse sessizce kaydeder
        const token = await registerForPushNotificationsAsync({ requestIfMissing: false });
        if (token && isMounted && userId) {
          await savePushTokenToSupabase(userId, token, language);
        }
      } catch (err) {
        log.error('Token alma hatası:', err);
      }
    }

    setupToken();

    return () => {
      isMounted = false;
    };
  }, [userId, language]);

  // Bildirime tıklanınca hemen yönlendirme yapılmaz, beklemeye alınır.
  // Uygulama bildirimle soğuk açıldığında oturum/profil kontrolü sürerken kök layout henüz
  // Stack'i çizmiyor; o anda yapılan router.push gezinmeyi bozup siyah ekranda bırakıyordu.
  // Yönlendirme canNavigate (oturum + profil hazır, Stack çizili) ve gezinme kabı hazır olunca yapılır.
  const pendingRef = useRef<AppNotificationData | null>(null);
  const handledIdsRef = useRef(new Set<string>());
  const [pendingTick, setPendingTick] = useState(0);

  const enqueueResponse = useCallback((response: Notifications.NotificationResponse, source: string) => {
    // Soğuk açılışta aynı bildirim hem getLastNotificationResponseAsync'ten hem dinleyiciden gelebilir
    const id = response.notification.request.identifier;
    if (handledIdsRef.current.has(id)) return;
    handledIdsRef.current.add(id);
    const data = response.notification.request.content.data as unknown as AppNotificationData;
    log.info(`Bildirim yönlendirmesi sıraya alındı (${source}):`, data);
    pendingRef.current = data;
    setPendingTick((t) => t + 1);
  }, []);

  // 2) Uygulama kapalıyken bildirime tıklanarak açıldıysa kontrol et.
  // getLastNotificationResponseAsync (deprecated) Android soğuk açılışta null dönüyordu (cihazda doğrulandı);
  // kütüphanenin önerdiği useLastNotificationResponse kancası yanıt gelince güncellenir.
  const lastResponse = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (!lastResponse) return;
    if (lastResponse.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    enqueueResponse(lastResponse, 'açılış');
  }, [lastResponse, enqueueResponse]);

  // Bekleyen yönlendirmeyi hazır olunca uygula
  useEffect(() => {
    if (!canNavigate || !pendingRef.current) return;

    let cancelled = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;

    const attempt = () => {
      if (cancelled) return;
      // Stack bu render'da yeni çizildiyse gezinme kabının hazır olması bir an sürebilir (en fazla ~2 sn bekle)
      if (!navigationRef.isReady() && tries++ < 20) {
        timer = setTimeout(attempt, 100);
        return;
      }
      const data = pendingRef.current;
      pendingRef.current = null;
      if (!data) return;
      try {
        handleNotificationNavigation(data, (target) => {
          router.push(target as any);
        });
      } catch (err) {
        log.error('Bildirim yönlendirmesi başarısız:', err);
      }
      // Bir sonraki açılışta aynı bildirim tekrar yönlendirmesin
      try {
        Notifications.clearLastNotificationResponse();
      } catch {
        // temizlenemezse de sorun değil: aynı bildirim kimliği zaten işlenmiş sayılıyor
      }
    };

    timer = setTimeout(attempt, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [canNavigate, pendingTick, router, navigationRef]);

  // 3) Bildirim dinleyicileri (Foreground & Tıklama)
  useEffect(() => {
    // Uygulama açıkken gelen bildirim
    notificationListener.current = Notifications.addNotificationReceivedListener((notification) => {
      log.debug('Foreground bildirim geldi:', notification.request.content.title);
      // Bildirim geldiyse sunucuda yeni veri var demektir: realtime kaçırmış olsa bile ilgili
      // sorguyu tazele. invalidate sadece ekranda açık sorguyu hemen çeker, diğerlerini bayat işaretler.
      // (Oda mesajları için push gönderilmiyor; oda tarafı realtime + yeniden bağlanma telafisiyle çalışır.)
      const data = (notification.request.content.data ?? {}) as Record<string, unknown>;
      if (data.type === 'dm') {
        const conversationId = data.conversationId ?? data.id;
        if (conversationId) {
          queryClient.invalidateQueries({ queryKey: dmKeys.messages(String(conversationId)) });
        }
        queryClient.invalidateQueries({ queryKey: [...dmKeys.all, 'conversations'] });
      } else if (data.type === 'pin_expiry' && data.cityId != null) {
        queryClient.invalidateQueries({ queryKey: messageKeys.pinned(Number(data.cityId)) });
      }
    });

    // Kullanıcı bildirime tıkladığında
    responseListener.current = Notifications.addNotificationResponseReceivedListener((response) => {
      enqueueResponse(response, 'tıklama');
    });

    return () => {
      if (notificationListener.current) {
        notificationListener.current.remove();
      }
      if (responseListener.current) {
        responseListener.current.remove();
      }
    };
  }, [queryClient, enqueueResponse]);
}
