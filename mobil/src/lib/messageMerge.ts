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

/**
 * Zaman damgasını milisaniyeye çevirir.
 * Postgres mikro saniye (6 hane) döndürebilir; bazı JS motorları 3 haneden fazlasını
 * ayrıştıramadığı için fazla haneler kırpılır. Ayrıştırılamazsa 0 döner.
 */
export const toMillis = (iso: string | null | undefined): number => {
  if (!iso) return 0;
  const normalized = iso.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const t = Date.parse(normalized);
  return Number.isNaN(t) ? 0 : t;
};

/** createdAt'e göre artan, kararlı sıralama (eşitlikte girdi sırası korunur). */
export const sortByCreatedAt = <T>(list: readonly T[], getCreatedAt: (m: T) => string): T[] =>
  list
    .map((m, i) => ({ m, i, t: toMillis(getCreatedAt(m)) }))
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
 * - Doluysa: taze sayfanın en eskisinden (sınır) eski önbellek mesajları korunur (yüklenmiş eski
 *   sayfalar kaybolmaz); sınır ve sonrasındaki önbellek mesajları taze sayfayla değiştirilir
 *   (o aralıkta silinenler düşer).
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
    : Math.min(...fresh.map((m) => toMillis(getCreatedAt(m))));

  const keptOlder: T[] = [];
  const keptProtected: T[] = [];
  for (const m of prior) {
    const id = getId(m);
    if (freshIds.has(id)) continue; // taze sürüm kullanılacak
    if (isProtected?.(m)) {
      keptProtected.push(m);
      continue;
    }
    if (!isCompleteHistory && toMillis(getCreatedAt(m)) < boundary) {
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
  const t = toMillis(getCreatedAt(item));
  // Çoğu durumda yeni mesaj en sona gider; sondan geriye doğru yer ara.
  let insertAt = list.length;
  while (insertAt > 0 && toMillis(getCreatedAt(list[insertAt - 1])) > t) {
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
