import { supabase } from '../lib/supabase';
import { Profile, PublicProfile, CreateProfileInput, UpdateProfileInput } from '../types/profile.types';
import { mapDatabaseError } from '../lib/errors';
import { CITIES_DATA } from '../data/cities';
import { logoutRevenueCatUser } from '../lib/purchases';

// Telefon numarası artık profiles.phone'da değil, istemciye kapalı profile_private
// tablosunda tutuluyor (supabase/sql/01_profiles_gizlilik.sql). profiles.phone her zaman
// NULL döner; kendi numaramızı get_my_profile_private RPC'si verir. SQL henüz
// uygulanmamışsa RPC yoktur, o durumda sütundaki eski değer kullanılır.
const resolveOwnPhone = async (columnPhone: string | null | undefined): Promise<string | null> => {
  const { data, error } = await supabase.rpc('get_my_profile_private');
  if (error || !data) {
    return columnPhone || null;
  }
  const privatePhone = (data as { phone?: string | null }).phone;
  return privatePhone || columnPhone || null;
};

// profiles.phone'a yazılacak değer: undefined = dokunma, NULL/'' = numarayı sil.
// Sunucu NULL'u "değişiklik yok" sayar (eski sürümler formda hep NULL gönderiyor);
// silmek için boş metin gönderilir.
const toPhoneColumnValue = (phone: string | null | undefined): string | undefined => {
  if (phone === undefined) return undefined;
  return phone ? phone : '';
};

// 1. KULLANICININ KENDİ PROFİLİ
export const getProfile = async (
  userId: string,
  options?: { includeStats?: boolean }
): Promise<Profile | null> => {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, first_name, last_name, city_id, avatar_url, hide_phone, phone, role, is_banned, banned_at, banned_reason, created_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw mapDatabaseError(error);
  }

  if (!data) {
    return null;
  }

  let blockedCount = 0;
  let convCount = 0;

  const phonePromise = resolveOwnPhone(data.phone);

  // MADDE 5: HEAD isteklerini sadece profil ekranı gerçekten istatistik istediğinde yap
  if (options?.includeStats) {
    const [blockedRes, convRes] = await Promise.all([
      supabase.from('blocked_users').select('*', { count: 'exact', head: true }).eq('blocker_id', userId),
      supabase.from('conversations').select('*', { count: 'exact', head: true }).or(`user_a.eq.${userId},user_b.eq.${userId}`),
    ]);
    blockedCount = blockedRes.count ?? 0;
    convCount = convRes.count ?? 0;
  }

  const phone = await phonePromise;

  const cityData = CITIES_DATA.find((c) => c.id === data.city_id);
  const cityName = cityData?.name ?? 'İstanbul';
  const plateCode = cityData?.plateCode ?? '34';

  return {
    id: data.id,
    first_name: data.first_name ?? '',
    last_name: data.last_name ?? '',
    city_id: data.city_id ?? 34,
    avatar_url: data.avatar_url,
    hide_phone: data.hide_phone ?? true,
    phone,
    role: data.role ?? 'user',
    is_banned: data.is_banned ?? false,
    banned_at: data.banned_at ?? null,
    banned_reason: data.banned_reason ?? null,
    blocked_count: blockedCount ?? 0,
    conversations_count: convCount ?? 0,
    created_at: data.created_at,
    // UI Helpers
    ad: data.first_name ?? '',
    soyad: data.last_name ?? '',
    sehir: cityName,
    plate_code: plateCode,
    numara_gizli: data.hide_phone ?? true,
  };
};

// 2. BAŞKA BİRİNİN PROFİLİ (public_profiles view'ı - Numara gizliliği garantili)
export const getPublicProfile = async (userId: string): Promise<PublicProfile | null> => {
  const { data, error } = await supabase
    .from('public_profiles')
    .select('*')
    .eq('id', userId)
    .single();

  if (error) {
    if (error.code === 'PGRST116') {
      return null;
    }
    throw mapDatabaseError(error);
  }

  const cityData = CITIES_DATA.find((c) => c.id === data.city_id);
  return {
    ...(data as PublicProfile),
    plate_code: cityData?.plateCode ?? '34',
  };
};

// 3. PROFİL OLUŞTURMA (UPSERT)
export const createProfile = async (
  userId: string,
  input: CreateProfileInput
): Promise<Profile> => {
  const firstName = input.first_name ?? input.ad ?? '';
  const lastName = input.last_name ?? input.soyad ?? '';
  const hidePhone = input.hide_phone ?? input.numara_gizli ?? true;
  let cityId = input.city_id;

  if (!cityId && input.sehir) {
    cityId = CITIES_DATA.find((c) => c.name === input.sehir)?.id ?? 34;
  }

  const upsertPayload: Record<string, unknown> = {
    id: userId,
    first_name: firstName,
    last_name: lastName,
    city_id: cityId ?? 34,
    avatar_url: input.avatar_url,
    hide_phone: hidePhone,
  };
  // phone yalnızca değiştiyse gönderilir; aksi halde mevcut numaraya dokunulmaz
  const phoneValue = toPhoneColumnValue(input.phone);
  if (phoneValue !== undefined) {
    upsertPayload.phone = phoneValue;
  }

  const { data, error } = await supabase
    .from('profiles')
    .upsert(upsertPayload, { onConflict: 'id' })
    .select('id, first_name, last_name, city_id, avatar_url, hide_phone, phone, role, is_banned, banned_at, banned_reason, created_at')
    .single();

  if (error) {
    throw mapDatabaseError(error);
  }

  const cityName = CITIES_DATA.find((c) => c.id === data.city_id)?.name ?? 'İstanbul';
  const phone = await resolveOwnPhone(data.phone);

  return {
    ...data,
    ad: data.first_name,
    soyad: data.last_name,
    sehir: cityName,
    numara_gizli: data.hide_phone,
    phone,
    blocked_count: 0,
    conversations_count: 0,
  };
};

// 4. PROFİL GÜNCELLEME
export const updateProfile = async (
  userId: string,
  input: UpdateProfileInput
): Promise<Profile> => {
  const updatePayload: Record<string, any> = {};

  if (input.first_name !== undefined || input.ad !== undefined) {
    updatePayload.first_name = input.first_name ?? input.ad;
  }
  if (input.last_name !== undefined || input.soyad !== undefined) {
    updatePayload.last_name = input.last_name ?? input.soyad;
  }
  const phoneValue = toPhoneColumnValue(input.phone);
  if (phoneValue !== undefined) {
    updatePayload.phone = phoneValue;
  }
  if (input.hide_phone !== undefined || input.numara_gizli !== undefined) {
    updatePayload.hide_phone = input.hide_phone ?? input.numara_gizli;
  }
  if (input.avatar_url !== undefined) {
    updatePayload.avatar_url = input.avatar_url;
  }
  if (input.city_id !== undefined) {
    updatePayload.city_id = input.city_id;
  } else if (input.sehir !== undefined) {
    updatePayload.city_id = CITIES_DATA.find((c) => c.name === input.sehir)?.id ?? 34;
  }

  const { data, error } = await supabase
    .from('profiles')
    .update(updatePayload)
    .eq('id', userId)
    .select('id, first_name, last_name, city_id, avatar_url, hide_phone, phone, role, is_banned, banned_at, banned_reason, created_at')
    .single();

  if (error) {
    throw mapDatabaseError(error);
  }

  const cityName = CITIES_DATA.find((c) => c.id === data.city_id)?.name ?? 'İstanbul';
  const phone = await resolveOwnPhone(data.phone);

  return {
    ...data,
    ad: data.first_name,
    soyad: data.last_name,
    sehir: cityName,
    numara_gizli: data.hide_phone,
    phone,
  };
};

// 5. HESAP VE VERİ SİLME (Apple & Google Play Store Compliance)
export const deleteAccountAndData = async (userId: string): Promise<void> => {
  // Katman 1: Güvenli RPC (delete_user_account) çağrısı
  const { error: rpcError } = await supabase.rpc('delete_user_account');

  if (rpcError) {
    // Katman 2: Edge Function (delete-account) çağrısı
    const { error: fnError } = await supabase.functions.invoke('delete-account', {
      body: { userId },
    });

    if (fnError) {
      // İki yol da başarısızsa hesap silinmemiştir: kullanıcıya "silindi" denmez, oturum açık kalır.
      // (İstemciden tablo tablo silmek auth kullanıcısını silmediği için gerçek bir silme sayılmaz.)
      console.warn('[deleteAccountAndData] Hesap silinemedi:', rpcError.message, fnError.message);
      // Mesaj boş bırakılır: ekran çevrilmiş "hesap silinemedi" metnini gösterir
      throw new Error();
    }
  }

  // Hesap silindi: RevenueCat kimliğini ayır ve oturumu kapat
  // (SIGNED_OUT olayı önbelleği temizler; kullanıcı silindiği için signOut hatası önemsenmez)
  await logoutRevenueCatUser();
  await supabase.auth.signOut();
};
