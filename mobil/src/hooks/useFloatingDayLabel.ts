import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, type ViewToken } from "react-native";
import type { Language, TranslationStructure as Translations } from "../i18n/types";
import { buildDayLabels, localeFor } from "../utils/messageDates";

const HIDE_AFTER_MS = 1200;

/**
 * Sohbet listesinde kaydırırken üstte çıkan tarih balonu.
 * Ekranda en üstteki mesajın gününü gösterir; sadece kullanıcı parmakla kaydırınca görünür,
 * kaydırma durduktan kısa süre sonra kaybolur. Programla yapılan kaydırmalarda (açılış,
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
  const activeRef = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const topIdRef = useRef<string | null>(null);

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

  const scheduleHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      activeRef.current = false;
      Animated.timing(opacity, { toValue: 0, duration: 250, useNativeDriver: true }).start();
    }, HIDE_AFTER_MS);
  }, [opacity]);

  const onScrollBeginDrag = useCallback(() => {
    if (!activeRef.current) {
      activeRef.current = true;
      opacity.stopAnimation();
      Animated.timing(opacity, { toValue: 1, duration: 120, useNativeDriver: true }).start();
    }
    scheduleHide();
  }, [opacity, scheduleHide]);

  const onScroll = useCallback(() => {
    if (activeRef.current) scheduleHide();
  }, [scheduleHide]);

  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    },
    []
  );

  return { label, opacity, viewabilityConfig, onViewableItemsChanged, onScroll, onScrollBeginDrag };
}
