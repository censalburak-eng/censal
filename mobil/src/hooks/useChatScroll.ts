import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Keyboard,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
} from 'react-native';

/** Alttan bu kadar pikselden yakınsa kullanıcı "en altta" sayılır. */
const NEAR_BOTTOM_PX = 120;
/** Üste bu kadar pikselden yakınsa eski sayfa istenir. */
const NEAR_TOP_PX = 400;
/** Eski sayfa istekleri arasında en az bu kadar beklenir (ör. çevrimdışıyken istek yağmurunu önler). */
const REACH_TOP_COOLDOWN_MS = 1500;

type UseChatScrollOptions<T> = {
  messages: readonly T[];
  getId: (m: T) => string;
  /** Mesajı bu cihazdaki kullanıcı mı gönderdi? (kendi mesajında her zaman alta kayılır) */
  isMine: (m: T) => boolean;
  /** Oda/sohbet kimliği; değişince kaydırma durumu sıfırlanır. */
  resetKey: string | number;
  /** Üste yaklaşınca çağrılır (eski sayfa yükleme). */
  onReachTop?: () => void;
  canLoadOlder?: boolean;
};

/**
 * Sohbet listesi (normal, ters çevrilmemiş FlatList) için ortak kaydırma davranışı:
 * - İlk açılışta en alta gider.
 * - Yeni mesaj gelince SADECE kullanıcı zaten en alttaysa ya da mesajı kendisi gönderdiyse alta kayar.
 * - Kullanıcı yukarıdayken yeni mesaj gelirse `showJumpToLatest` true olur.
 * - Üste yaklaşınca eski sayfa ister (konum korunması `maintainVisibleContentPosition` ile).
 * - Tek klavye dinleyicisi: klavye açılınca sadece en alttaysa alta kayar.
 */
export function useChatScroll<T>({
  messages,
  getId,
  isMine,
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

  // Durum, oda/sohbet anahtarıyla etiketlenir; anahtar değişince efekt gerekmeden sıfırlanır.
  const [scrollState, setScrollState] = useState<{
    key: string | number;
    nearBottom: boolean;
    seenLastId: string | null;
  }>({ key: resetKey, nearBottom: true, seenLastId: null });
  const current =
    scrollState.key === resetKey ? scrollState : { key: resetKey, nearBottom: true, seenLastId: null };

  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : undefined;
  const lastId = lastMessage ? getId(lastMessage) : null;
  const lastIsMine = lastMessage ? isMine(lastMessage) : false;

  const showJumpToLatest = !current.nearBottom && lastId !== null && lastId !== current.seenLastId;

  // Oda/sohbet değişince ref'leri sıfırla (aşağıdaki kaydırma efektinden önce çalışmalı)
  useEffect(() => {
    initialScrollDoneRef.current = false;
    prevLastIdRef.current = null;
    nearBottomRef.current = true;
  }, [resetKey]);

  // İlk açılış ve yeni son mesaj
  useEffect(() => {
    if (!lastId) return;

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

    if (nearBottomRef.current || lastIsMine) {
      const timer = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: true });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [lastId, lastIsMine]);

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

    setScrollState((prev) => {
      const base = prev.key === resetKey ? prev : { key: resetKey, nearBottom: true, seenLastId: null };
      const seenLastId = nearBottom ? lastId : base.seenLastId;
      if (prev.key === resetKey && base.nearBottom === nearBottom && base.seenLastId === seenLastId) {
        return prev;
      }
      return { key: resetKey, nearBottom, seenLastId };
    });

    if (
      onReachTop &&
      canLoadOlder &&
      initialScrollDoneRef.current &&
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
    if (!initialScrollDoneRef.current && messages.length > 0) {
      listRef.current?.scrollToEnd({ animated: false });
    }
  };

  const jumpToLatest = useCallback(() => {
    listRef.current?.scrollToEnd({ animated: true });
  }, []);

  const scrollToIndex = useCallback((index: number) => {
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
    onScrollToIndexFailed,
    showJumpToLatest,
    jumpToLatest,
    scrollToIndex,
  };
}
