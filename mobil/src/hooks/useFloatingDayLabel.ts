import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, type NativeScrollEvent, type NativeSyntheticEvent, type ViewToken } from "react-native";
import type { Language, TranslationStructure as Translations } from "../i18n/types";
import { buildDayLabels, localeFor } from "../utils/messageDates";

/**
 * Listenin en üstündeyken (ilk günün ayracı ekrandayken) balon gösterilmez,
 * yoksa aynı tarih alt alta iki kez görünür. Başlık + ilk ayraç yüksekliği kadar.
 */
const TOP_ZONE_PX = 90;

/**
 * Sohbet listesinde üstte duran tarih balonu: ekranda en üstteki mesajın gününü gösterir.
 * Kullanıcı ilk kez parmakla kaydırınca görünür (açılıştaki programlı kaydırmada çıkmaz),
 * sonra açık kalır; sadece listenin en üstünde gizlenir.
 */
export function useFloatingDayLabel<T>(params: {
  items: T[];
  getId: (item: T) => string;
  getDate: (item: T) => string | null | undefined;
  t: Translations;
  language: Language;
}) {
  const { items, getId, getDate, t, language } = params;

  const labels = useMemo(
    () => buildDayLabels(items, getId, getDate, t, localeFor(language)),
    // getId/getDate ekranda satır içi tanımlı; değişmeleri etiketi değiştirmez
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, t, language]
  );
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  const getIdRef = useRef(getId);
  getIdRef.current = getId;

  const [label, setLabel] = useState<string | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const topIdRef = useRef<string | null>(null);

  const startedRef = useRef(false);
  const atTopRef = useRef(false);
  const shownRef = useRef(false);

  const applyVisibility = useCallback(() => {
    const want = startedRef.current && !atTopRef.current;
    if (want === shownRef.current) return;
    shownRef.current = want;
    opacity.stopAnimation();
    Animated.timing(opacity, {
      toValue: want ? 1 : 0,
      duration: want ? 120 : 150,
      useNativeDriver: true,
    }).start();
  }, [opacity]);

  // FlatList bu iki değerin sonradan değişmesine izin vermiyor: ref ile sabit tutulur
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 1 }).current;
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    let top: ViewToken | null = null;
    for (const v of viewableItems) {
      if (v.index == null || !v.item) continue;
      if (!top || (top.index ?? 0) > v.index) top = v;
    }
    if (!top) return;
    const id = getIdRef.current(top.item as T);
    topIdRef.current = id;
    const next = labelsRef.current.get(id) ?? null;
    setLabel((prev) => (prev === next ? prev : next));
  }).current;

  // Yeni sayfa yüklenince/dil değişince en üstteki mesajın etiketi güncel kalsın
  useEffect(() => {
    if (!topIdRef.current) return;
    const next = labels.get(topIdRef.current) ?? null;
    setLabel((prev) => (prev === next ? prev : next));
  }, [labels]);

  const onScrollBeginDrag = useCallback(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    applyVisibility();
  }, [applyVisibility]);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const atTop = e.nativeEvent.contentOffset.y < TOP_ZONE_PX;
      if (atTop === atTopRef.current) return;
      atTopRef.current = atTop;
      applyVisibility();
    },
    [applyVisibility]
  );

  return { label, opacity, viewabilityConfig, onViewableItemsChanged, onScroll, onScrollBeginDrag };
}
