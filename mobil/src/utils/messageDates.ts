import type { Language, TranslationStructure as Translations } from "../i18n/types";

/** Sunucudan gelen tarih metnini Date'e çevirir ("2026-12-10 14:03" biçimini de kabul eder). */
export const parseMessageDate = (value?: string | null): Date | null => {
  if (!value) return null;
  const clean =
    value.includes(" ") && !value.includes("T") ? value.replace(" ", "T") : value;
  const d = new Date(clean);
  return isNaN(d.getTime()) ? null : d;
};

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

export const localeFor = (language: Language): string =>
  language === "ar" ? "ar-EG" : language === "en" ? "en-US" : language === "ru" ? "ru-RU" : "tr-TR";

/**
 * WhatsApp tarzı gün etiketi:
 * Bugün / Dün / son 7 gün içinde gün adı / bu yıl "10 Aralık Çarşamba" / eski yıllar "10 Aralık 2025".
 */
export const formatDayLabel = (
  date: Date,
  t: Translations,
  locale: string,
  now: Date = new Date()
): string => {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfDate.getTime()) / 86_400_000);

  if (diffDays <= 0) return t.messageItem.dateToday;
  if (diffDays === 1) return t.messageItem.dateYesterday;

  try {
    if (diffDays < 7) {
      return date.toLocaleDateString(locale, { weekday: "long" });
    }
    if (date.getFullYear() === now.getFullYear()) {
      return date.toLocaleDateString(locale, { day: "numeric", month: "long", weekday: "long" });
    }
    return date.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
  } catch {
    const dd = String(date.getDate()).padStart(2, "0");
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    return `${dd}.${mm}.${date.getFullYear()}`;
  }
};

/**
 * Her mesajın id'sine kendi gününün etiketini eşler (kaydırırken üstte çıkan tarih balonu için).
 * Aynı gün için etiket bir kez hesaplanır.
 */
export const buildDayLabels = <T,>(
  items: T[],
  getId: (item: T) => string,
  getDate: (item: T) => string | null | undefined,
  t: Translations,
  locale: string
): Map<string, string> => {
  const result = new Map<string, string>();
  const byDay = new Map<string, string>();
  const now = new Date();
  for (const item of items) {
    if (!item) continue;
    const d = parseMessageDate(getDate(item));
    if (!d) continue;
    const key = dayKey(d);
    let label = byDay.get(key);
    if (label === undefined) {
      label = formatDayLabel(d, t, locale, now);
      byDay.set(key, label);
    }
    result.set(getId(item), label);
  }
  return result;
};

/**
 * Eskiden yeniye sıralı mesaj listesinde, her günün ilk mesajının id'sine o günün etiketini eşler.
 * Liste ekranı bu etiketi mesajın üstüne ayraç olarak çizer.
 */
export const buildDaySeparators = <T,>(
  items: T[],
  getId: (item: T) => string,
  getDate: (item: T) => string | null | undefined,
  t: Translations,
  locale: string
): Map<string, string> => {
  const result = new Map<string, string>();
  const now = new Date();
  let lastKey: string | null = null;
  for (const item of items) {
    if (!item) continue;
    const d = parseMessageDate(getDate(item));
    if (!d) continue;
    const key = dayKey(d);
    if (key !== lastKey) {
      result.set(getId(item), formatDayLabel(d, t, locale, now));
      lastKey = key;
    }
  }
  return result;
};
