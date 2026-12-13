-- 05 · Mavi tik (onaylı hesap)
-- profiles tablosuna is_verified / verified_at sütunları ekler.
-- Mavi tiki SADECE admin (panel) verebilir/geri alabilir: kullanıcı kendi profilini
-- güncellerken bu alanları değiştirmeye çalışırsa tetikleyici eski değeri geri koyar
-- (hata vermez, uygulamanın profil kaydı bozulmaz).
-- Tek transaction. Geri almak için: 05_geri_al.sql
--
-- UYGULANMADI (hazır). Uygulama sırası: önce bu SQL, sonra yeni uygulama sürümü.

begin;

-- 1) Yedek: profillerin şu anki hali (veri değişmiyor ama kural gereği)
create schema if not exists censal_yedek;
create table censal_yedek.profiles_05_mavi_tik as
  select * from public.profiles;
alter table censal_yedek.profiles_05_mavi_tik enable row level security;

-- 2) Yeni sütunlar
alter table public.profiles
  add column if not exists is_verified boolean not null default false,
  add column if not exists verified_at timestamptz;

-- profiles'ta sütun bazlı SELECT yetkisi var (01): yeni sütunlar ayrıca açılmalı,
-- yoksa uygulamanın profil join'leri "permission denied" alır.
grant select (is_verified, verified_at) on public.profiles to anon, authenticated;

-- 3) Koruma: admin olmayan kimse mavi tik alanlarını değiştiremez
create or replace function public.profiles_mavi_tik_koru()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- Admin (panel), SQL Editor ve sunucu rolleri serbest
  if current_user in ('postgres', 'service_role', 'supabase_admin') or public.is_admin() then
    if new.is_verified and (tg_op = 'INSERT' or not coalesce(old.is_verified, false)) then
      new.verified_at := coalesce(new.verified_at, now());
    elsif not new.is_verified then
      new.verified_at := null;
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.is_verified := false;
    new.verified_at := null;
  else
    new.is_verified := old.is_verified;
    new.verified_at := old.verified_at;
  end if;
  return new;
end
$$;
revoke all on function public.profiles_mavi_tik_koru() from public, anon, authenticated;

drop trigger if exists a_profiles_mavi_tik_koru on public.profiles;
create trigger a_profiles_mavi_tik_koru
  before insert or update on public.profiles
  for each row execute function public.profiles_mavi_tik_koru();

-- 4) Doğrulama (beklenmeyen durumda tüm transaction geri alınır)
do $$
begin
  if not has_column_privilege('authenticated', 'public.profiles', 'is_verified', 'SELECT') then
    raise exception '05: authenticated is_verified okuyamıyor';
  end if;
  if not has_column_privilege('anon', 'public.profiles', 'is_verified', 'SELECT') then
    raise exception '05: anon is_verified okuyamıyor (girişsiz sabit ilanlar kırılır)';
  end if;
  if has_column_privilege('authenticated', 'public.profiles', 'push_token', 'SELECT') then
    raise exception '05: push_token okunabilir hale gelmiş, durduruldu';
  end if;
end
$$;

commit;

-- 5) Kontrol
select count(*) as toplam, count(*) filter (where is_verified) as mavi_tikli from public.profiles;
