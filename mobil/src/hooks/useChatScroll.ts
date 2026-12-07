import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Keyboard,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
} from 'react-native';
import { toMicros } from '../lib/messageMerge';

/** Alttan bu kadar pikselden yakınsa kullanıcı "en altta" sayılır. */
const NEAR_BOTTOM_PX = 120;
/** Üste bu kadar pikselden yakınsa eski sayfa istenir. */
const NEAR_TOP_PX = 400;
/** Eski sayfa istekleri arasında en az bu kadar beklenir (ör. çevrimdışıyken istek yağmurunu önler). */
const REACH_TOP_COOLDOWN_MS = 1500;

type UseChatScrollOptions<T> = {
  messages: readonly T[];
  getId: (m: T) => string;
  getCreatedAt: (m: T) => string;
  /**
   * Mesaj bu cihazdan az önce gönderilmiş, henüz onaylanmamış (temp_/optimistic_) mı?
   * Sadece bu durumda kullanıcı yukarıdaysa bile alta kayılır. Başka cihazdan gelen kendi
   * mesajı ya da temp→gerçek id değişimi zorla kaydırmaz.
   */
  isPending: (m: T) => boolean;
  /** Oda/sohbet kimliği; değişince kaydırma durumu sıfırlanır. */
  resetKey: string | number;
  /** Üste yaklaşınca çağrılır (eski sayfa yükleme). */
  onReachTop?: () => void;
  canLoadOlder?: boolean;
};

/**
 * Sohbet listesi (normal, ters çevrilmemiş FlatList) için ortak kaydırma davranışı:
 * - İlk açılışta en alta gider.
 * - Yeni mesaj gelince SADECE kullanıcı zaten en alttaysa ya da mesajı bu cihazdan az önce
 *   gönderdiyse alta kayar.
 * - Kullanıcı yukarıdayken gördüğünden daha yeni bir mesaj gelirse `showJumpToLatest` true olur
 *   (son mesajın silinmesi düğmeyi göstermez).
 * - Liste boşalırsa (ör. önbellek sıfırlandı) ilk açılış davranışı yeniden uygulanır.
 * - Üste yaklaşınca eski sayfa ister (konum korunması `maintainVisibleContentPosition` ile).
 * - Tek klavye dinleyicisi: klavye açılınca sadece en alttaysa alta kayar.
 */
export function useChatScroll<T>({
  messages,
  getId,
  getCreatedAt,
  isPending,
  resetKey,
  onReachTop,
  canLoadOlder = false,
}: UseChatScrollOptions<T>) {
  const listRef = useRef<FlatList<T>>(null);
  const initialScrollDoneRef = useRef(false);
  const prevLastIdRef = useRef<string | null>(null);
  const nearBottomRef = useRef(true);
  const scrollToIndexAttemptsRef = useRef(0);
  const lastReachTopAtRef = useRef(0);
  // Kullanıcı listeyi parmağıyla en az bir kez kaydırdı mı? Bundan önce liste "alta yapışık" kalır
  // ve eski sayfa istenmez: açılışta satır yükseklikleri/görseller sonradan ölçülüp liste uzadıkça
  // tekrar alta gidilir, yarıda kalıp üste yakın sanılarak eski sayfa yüklenmez.
  const userDraggedRef = useRef(false);
  // İçerik büyüyünce (yeni ölçülen satır, yüklenen görsel) alta yapışılsın mı?
  const stickToBottomRef = useRef(true);

  // Durum, oda/sohbet anahtarıyla etiketlenir; anahtar değişince efekt gerekmeden sıfırlanır.
  // seenUntil: kullanıcının en altta iken gördüğü son mesajın zamanı (mikro saniye).
  const [scrollState, setScrollState] = useState<{
    key: string | number;
    nearBottom: boolean;
    seenUntil: number | null;
  }>({ key: resetKey, nearBottom: true, seenUntil: null });
  const current =
    scrollState.key === resetKey ? scrollState : { key: resetKey, nearBottom: true, seenUntil: null };

  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : undefined;
  const lastId = lastMessage ? getId(lastMessage) : null;
  const lastIsPending = lastMessage ? isPending(lastMessage) : false;
  const lastAt = lastMessage ? toMicros(getCreatedAt(lastMessage)) : null;

  const showJumpToLatest =
    !current.nearBottom && lastAt !== null && current.seenUntil !== null && lastAt > current.seenUntil;

  // Oda/sohbet değişince ref'leri sıfırla (aşağıdaki kaydırma efektinden önce çalışmalı)
  useEffect(() => {
    initialScrollDoneRef.current = false;
    prevLastIdRef.current = null;
    nearBottomRef.current = true;
    userDraggedRef.current = false;
    stickToBottomRef.current = true;
  }, [resetKey]);

  // İlk açılış ve yeni son mesaj
  useEffect(() => {
    if (!lastId) {
      // Liste boşaldı/sıfırlandı (ör. engel kaldırınca önbellek reset'i): veri geri gelince
      // ilk açılıştaki gibi en alta gidilsin.
      initialScrollDoneRef.current = false;
      prevLastIdRef.current = null;
      nearBottomRef.current = true;
      userDraggedRef.current = false;
      stickToBottomRef.current = true;
      return;
    }

    if (!initialScrollDoneRef.current) {
      const t1 = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: false });
      }, 50);
      const t2 = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: false });
        initialScrollDoneRef.current = true;
        prevLastIdRef.current = lastId;
      }, 200);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }

    // Eski sayfa yüklemek son mesajı değiştirmez; sadece listenin sonuna yeni mesaj gelince bakılır
    if (prevLastIdRef.current === lastId) return;
    prevLastIdRef.current = lastId;

    if (nearBottomRef.current || lastIsPending) {
      const timer = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: true });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [lastId, lastIsPending]);

  // Klavye açılınca, kullanıcı en alttaysa son mesajlar klavyenin altında kalmasın
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(showEvent, () => {
      if (!nearBottomRef.current) return;
      setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: true });
      }, 100);
    });
    return () => sub.remove();
  }, []);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const distanceFromBottom = contentSize.height - layoutMeasurement.height - contentOffset.y;
    const nearBottom = distanceFromBottom < NEAR_BOTTOM_PX;
    nearBottomRef.current = nearBottom;
    // Kullanıcı kaydırmaya başladıktan sonra: altta ise yapışık kal, yukarı çıktıysa bırak.
    // Ondan önce programatik kaydırmanın ara konumları yapışıklığı bozmaz.
    if (userDraggedRef.current) stickToBottomRef.current = nearBottom;

    setScrollState((prev) => {
      const base = prev.key === resetKey ? prev : { key: resetKey, nearBottom: true, seenUntil: null };
      // Altta iken görülen en yeni zamanı ileri taşı (son mesaj silinse bile geri gitmez)
      const seenUntil =
        nearBottom && lastAt !== null ? Math.max(lastAt, base.seenUntil ?? lastAt) : base.seenUntil;
      if (prev.key === resetKey && base.nearBottom === nearBottom && base.seenUntil === seenUntil) {
        return prev;
      }
      return { key: resetKey, nearBottom, seenUntil };
    });

    if (
      onReachTop &&
      canLoadOlder &&
      initialScrollDoneRef.current &&
      userDraggedRef.current &&
      contentOffset.y < NEAR_TOP_PX &&
      contentSize.height > layoutMeasurement.height
    ) {
      const now = Date.now();
      if (now - lastReachTopAtRef.current >= REACH_TOP_COOLDOWN_MS) {
        lastReachTopAtRef.current = now;
        onReachTop();
      }
    }
  };

  const onContentSizeChange = () => {
    if (messages.length > 0 && (!initialScrollDoneRef.current || stickToBottomRef.current)) {
      listRef.current?.scrollToEnd({ animated: false });
    }
  };

  const onScrollBeginDrag = () => {
    userDraggedRef.current = true;
  };

  const jumpToLatest = useCallback(() => {
    stickToBottomRef.current = true;
    listRef.current?.scrollToEnd({ animated: true });
  }, []);

  const scrollToIndex = useCallback((index: number) => {
    // Alıntıya/eski mesaja atlarken alta geri çekilmesin
    stickToBottomRef.current = false;
    userDraggedRef.current = true;
    scrollToIndexAttemptsRef.current = 0;
    listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.3 });
  }, []);

  // Henüz çizilmemiş bir mesaja (ör. alıntı) atlanırken FlatList hata verir; önce yaklaşık
  // konuma kaydırıp birkaç kez yeniden dene.
  const onScrollToIndexFailed = (info: { index: number; averageItemLength: number }) => {
    if (scrollToIndexAttemptsRef.current >= 3) return;
    scrollToIndexAttemptsRef.current += 1;
    listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true });
    setTimeout(() => {
      listRef.current?.scrollToIndex({ index: info.index, animated: true, viewPosition: 0.3 });
    }, 300);
  };

  return {
    listRef,
    onScroll,
    onContentSizeChange,
    onLayout: onContentSizeChange,
    onScrollBeginDrag,
    onScrollToIndexFailed,
    showJumpToLatest,
    jumpToLatest,
    scrollToIndex,
  };
}
