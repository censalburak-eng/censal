/**
 * Sohbet önbelleği birleştirme yardımcıları (oda + DM ortak).
 *
 * Bu dosyadaki birleştirme fonksiyonları saftır: girdiyi değiştirmez, yan etkisi yoktur.
 * Böylece "yenileme yüklenmiş eski sayfaları ezmesin" kuralı tek yerde ve test edilebilir durur.
 * Dosyanın sonundaki SyncTracker ise küçük, durum tutan bir yardımcıdır (saf değildir).
 */

export type MergeAccessors<T> = {
  getId: (m: T) => string;
  getCreatedAt: (m: T) => string;
};

export type MergeLatestOptions<T> = MergeAccessors<T> & {
  /** Sunucudan istenen sayfa boyutu. Taze sayfa bundan kısaysa sohbetin tamamı gelmiş demektir. */
  pageSize: number;
  /**
   * Taze sayfada olmasa bile korunacak önbellek mesajları:
   * gönderimi süren geçici mesajlar ve sorgu sürerken realtime ile gelenler.
   */
  isProtected?: (m: T) => boolean;
  /** Yerelde silinmiş, sunucu henüz yansıtmamış olabilecek id'ler. Hiçbir koşulda listeye girmez. */
  isExcluded?: (id: string) => boolean;
};

const TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/**
 * Zaman damgasını mikro saniye hassasiyetli sayıya çevirir (sıralama ve sınır karşılaştırması için).
 * Desteklenen biçimler: PostgREST/realtime (`2026-12-03T10:00:00.123456+00:00`), Postgres metin
 * çıktısı (`2026-12-03 10:00:00.123456+00`), JS (`...123Z`), kesirsiz ya da kısa kesirli değerler.
 * Bazı JS motorları 3 haneden fazla kesri ayrıştıramadığı için kesir elle işlenir.
 * Ayrıştırılamazsa 0 döner. Değer ~1,8e15 olup Number.MAX_SAFE_INTEGER sınırının altındadır.
 */
export const toMicros = (iso: string | null | undefined): number => {
  if (!iso) return 0;
  const match = TIMESTAMP_RE.exec(iso.trim());
  if (!match) return 0;
  const [, date, time, fraction = '', rawOffset] = match;
  const digits = `${fraction}000000`;
  let offset = 'Z';
  if (rawOffset && rawOffset.toUpperCase() !== 'Z') {
    const sign = rawOffset[0];
    const nums = rawOffset.slice(1).replace(':', '');
    offset = `${sign}${nums.slice(0, 2)}:${(nums.slice(2) || '00').padEnd(2, '0')}`;
  }
  // Saniyesiz değer (ör. 10:00) için saniye ekle
  const fullTime = time.length === 5 ? `${time}:00` : time;
  const ms = Date.parse(`${date}T${fullTime}.${digits.slice(0, 3)}${offset}`);
  if (Number.isNaN(ms)) return 0;
  return ms * 1000 + Number(digits.slice(3, 6));
};

/** Zaman damgasını milisaniyeye çevirir (mikro saniyeler atılır). Ayrıştırılamazsa 0 döner. */
export const toMillis = (iso: string | null | undefined): number => Math.floor(toMicros(iso) / 1000);

/** createdAt'e göre artan, kararlı sıralama (eşitlikte girdi sırası korunur). */
export const sortByCreatedAt = <T>(list: readonly T[], getCreatedAt: (m: T) => string): T[] =>
  list
    .map((m, i) => ({ m, i, t: toMicros(getCreatedAt(m)) }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.m);

/** Aynı id birden fazla kez varsa SONUNCUSU kalır; sıralama değişmez. */
const dedupeKeepLast = <T>(list: readonly T[], getId: (m: T) => string): T[] => {
  const lastIndex = new Map<string, number>();
  list.forEach((m, i) => lastIndex.set(getId(m), i));
  return list.filter((m, i) => lastIndex.get(getId(m)) === i);
};

/**
 * Tazelenen "son sayfa"yı önbellekle birleştirir.
 *
 * - Taze sayfa kısaysa (< pageSize) sohbetin tamamı gelmiştir: korunan mesajlar dışındaki
 *   bütün önbellek atılır (silinenler düşer).
 * - Doluysa: taze sayfanın en eskisinden (sınır) eski ya da ona EŞİT zamanlı önbellek mesajları
 *   korunur (yüklenmiş eski sayfalar kaybolmaz; aynı anda yazılmış ama sayfaya sığmamış kardeş
 *   mesaj "silinmiş" sayılmaz). Sınırdan yeni önbellek mesajları taze sayfayla değiştirilir
 *   (o aralıkta silinenler düşer). Karşılaştırma mikro saniye hassasiyetindedir.
 * - Korunan mesajlar (geçici / sorgu sırasında gelen) her durumda kalır.
 * - id ile tekilleştirilir; çakışmada taze sunucu verisi kazanır. Sonuç createdAt'e göre sıralıdır.
 */
export const mergeLatestPage = <T>(
  cached: readonly T[] | undefined,
  fresh: readonly T[],
  opts: MergeLatestOptions<T>
): T[] => {
  const { getId, getCreatedAt, pageSize, isProtected, isExcluded } = opts;
  const freshIds = new Set(fresh.map(getId));
  const prior = cached ?? [];

  const isCompleteHistory = fresh.length < pageSize;
  const boundary = isCompleteHistory
    ? Number.POSITIVE_INFINITY
    : Math.min(...fresh.map((m) => toMicros(getCreatedAt(m))));

  const keptOlder: T[] = [];
  const keptProtected: T[] = [];
  for (const m of prior) {
    const id = getId(m);
    if (freshIds.has(id)) continue; // taze sürüm kullanılacak
    if (isProtected?.(m)) {
      keptProtected.push(m);
      continue;
    }
    if (!isCompleteHistory && toMicros(getCreatedAt(m)) <= boundary) {
      keptOlder.push(m);
    }
    // aksi halde: taze aralıkta ama sunucuda yok => silinmiş, düşür
  }

  const combined = dedupeKeepLast([...keptOlder, ...fresh, ...keptProtected], getId).filter(
    (m) => !isExcluded?.(getId(m))
  );
  return sortByCreatedAt(combined, getCreatedAt);
};

/**
 * Yukarı kaydırınca gelen eski sayfayı önbelleğe ekler.
 * Önbellekteki kayıt (realtime ile güncellenmiş olabilir) korunur, eksikler eklenir.
 */
export const mergeOlderPage = <T>(
  cached: readonly T[] | undefined,
  older: readonly T[],
  opts: MergeAccessors<T> & { isExcluded?: (id: string) => boolean }
): T[] => {
  const { getId, getCreatedAt, isExcluded } = opts;
  const prior = cached ?? [];
  const priorIds = new Set(prior.map(getId));
  const additions = older.filter((m) => !priorIds.has(getId(m)) && !isExcluded?.(getId(m)));
  if (additions.length === 0) return prior.slice();
  return sortByCreatedAt([...additions, ...prior], getCreatedAt);
};

/** Mesajı createdAt sırasına göre yerine koyar; aynı id varsa yerinde değiştirir. */
export const upsertSorted = <T>(list: readonly T[], item: T, opts: MergeAccessors<T>): T[] => {
  const { getId, getCreatedAt } = opts;
  const id = getId(item);
  if (list.some((m) => getId(m) === id)) {
    return list.map((m) => (getId(m) === id ? item : m));
  }
  const t = toMicros(getCreatedAt(item));
  // Çoğu durumda yeni mesaj en sona gider; sondan geriye doğru yer ara.
  let insertAt = list.length;
  while (insertAt > 0 && toMicros(getCreatedAt(list[insertAt - 1])) > t) {
    insertAt -= 1;
  }
  return [...list.slice(0, insertAt), item, ...list.slice(insertAt)];
};

export const removeById = <T>(list: readonly T[], id: string, getId: (m: T) => string): T[] =>
  list.filter((m) => getId(m) !== id);

// ─── SyncTracker (durum tutar) ─────────────────────────────────────────────

const ARRIVAL_TTL_MS = 2 * 60_000;
const DELETION_TTL_MS = 10 * 60_000;

export type SyncTracker = {
  /** Realtime ya da gönderim yanıtıyla gelen mesajı kaydeder. */
  markArrived: (id: string) => void;
  /** Mesaj verilen andan (Date.now() cinsinden) sonra mı geldi? */
  arrivedSince: (id: string, since: number) => boolean;
  markDeleted: (id: string) => void;
  unmarkDeleted: (id: string) => void;
  isDeleted: (id: string) => boolean;
};

const createSyncTracker = (): SyncTracker => {
  const arrivals = new Map<string, number>();
  const deletions = new Map<string, number>();

  const prune = (map: Map<string, number>, ttl: number) => {
    const cutoff = Date.now() - ttl;
    for (const [id, at] of map) {
      if (at < cutoff) map.delete(id);
    }
  };

  return {
    markArrived: (id) => {
      prune(arrivals, ARRIVAL_TTL_MS);
      arrivals.set(id, Date.now());
    },
    arrivedSince: (id, since) => (arrivals.get(id) ?? -1) >= since,
    markDeleted: (id) => {
      prune(deletions, DELETION_TTL_MS);
      deletions.set(id, Date.now());
    },
    unmarkDeleted: (id) => {
      deletions.delete(id);
    },
    isDeleted: (id) => deletions.has(id),
  };
};

const trackers = new Map<string, SyncTracker>();

/** Sohbet başına (ör. `room:34`, `dm:<uuid>`) tek bir tracker döndürür. */
export const getSyncTracker = (key: string): SyncTracker => {
  let tracker = trackers.get(key);
  if (!tracker) {
    tracker = createSyncTracker();
    trackers.set(key, tracker);
  }
  return tracker;
};
