// Telefon numarası artık profiles.phone'da değil (supabase/sql/01_profiles_gizlilik.sql):
// numaralar istemciye kapalı profile_private tablosunda, admin onları sadece
// is_admin() filtreli admin_profiles view'ından okuyabilir.
// SQL henüz uygulanmadıysa admin_profiles yoktur; o durumda eski profiles tablosuna düşülür.

type QueryResult<T> = { data: T[] | null; error: { code?: string; message?: string } | null; count?: number | null };

const MISSING_RELATION_CODES = new Set(['PGRST205', '42P01']);

export type AdminProfilesTable = 'admin_profiles' | 'profiles';

export async function queryAdminProfiles<T>(
  build: (table: AdminProfilesTable) => PromiseLike<QueryResult<T>>
): Promise<QueryResult<T>> {
  const res = await build('admin_profiles');
  if (res.error && res.error.code && MISSING_RELATION_CODES.has(res.error.code)) {
    return build('profiles');
  }
  return res;
}
