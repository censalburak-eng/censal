import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, type NativeScrollEvent, type NativeSyntheticEvent, type ViewToken } from "react-native";
import type { Language, TranslationStructure as Translations } from "../i18n/types";
import { buildDayLabels, localeFor } from "../utils/messageDates";

/** Kaydırma bittikten bu kadar sonra balon kaybolur. */
const HIDE_AFTER_MS = 1000;
/**
 * Listenin en üstündeyken (ilk günün ayracı ekrandayken) balon gösterilmez,
 * yoksa aynı tarih alt alta iki kez görünür. Başlık + ilk ayraç yüksekliği kadar.
 */
const TOP_ZONE_PX = 90;

/**
 * Sohbet listesinde kaydırırken üstte çıkan tarih balonu.
 * Ekranda en üstteki mesajın gününü gösterir; sadece kullanıcı parmakla kaydırınca görünür,
 * kaydırma bitince kısa süre sonra kaybolur. Programla yapılan kaydırmalarda (açılış,
 * "en alta git") çıkmaz.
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

  // Görünürlük: kullanıcı kaydırıyor (active) VE listenin en üstünde değiliz
  const activeRef = useRef(false);
  const draggingRef = useRef(false);
  const atTopRef = useRef(false);
  const shownRef = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyVisibility = useCallback(() => {
    const want = activeRef.current && !atTopRef.current;
    if (want === shownRef.current) return;
    shownRef.current = want;
    opacity.stopAnimation();
    Animated.timing(opacity, {
      toValue: want ? 1 : 0,
      duration: want ? 120 : 200,
      useNativeDriver: true,
    }).start();
  }, [opacity]);

  const clearHide = useCallback(() => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHide();
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null;
      activeRef.current = false;
      applyVisibility();
    }, HIDE_AFTER_MS);
  }, [applyVisibility, clearHide]);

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
    draggingRef.current = true;
    activeRef.current = true;
    clearHide();
    applyVisibility();
  }, [applyVisibility, clearHide]);

  const onScrollEndDrag = useCallback(() => {
    draggingRef.current = false;
    if (activeRef.current) scheduleHide();
  }, [scheduleHide]);

  const onMomentumScrollEnd = useCallback(() => {
    if (activeRef.current && !draggingRef.current) scheduleHide();
  }, [scheduleHide]);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const atTop = e.nativeEvent.contentOffset.y < TOP_ZONE_PX;
      if (atTop !== atTopRef.current) {
        atTopRef.current = atTop;
        applyVisibility();
      }
      // Parmak bırakıldıktan sonraki süzülme: her olayda süre baştan başlar,
      // süzülme bitince (onMomentumScrollEnd gelmese bile) balon kaybolur
      if (activeRef.current && !draggingRef.current) scheduleHide();
    },
    [applyVisibility, scheduleHide]
  );

  useEffect(() => clearHide, [clearHide]);

  return {
    label,
    opacity,
    viewabilityConfig,
    onViewableItemsChanged,
    onScroll,
    onScrollBeginDrag,
    onScrollEndDrag,
    onMomentumScrollEnd,
  };
}
