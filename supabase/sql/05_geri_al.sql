-- 05 geri al · Mavi tik sütunlarını ve korumasını kaldırır.
-- ÖNCE uygulamanın is_verified okumayan sürümüne dönüldüğünden emin ol:
-- yeni sürüm profil join'lerinde is_verified seçer, sütun kalkarsa mesajlar yüklenmez.
begin;
drop trigger if exists a_profiles_mavi_tik_koru on public.profiles;
drop function if exists public.profiles_mavi_tik_koru();
alter table public.profiles
  drop column if exists is_verified,
  drop column if exists verified_at;
commit;
-- Yedek tablo (censal_yedek.profiles_05_mavi_tik) işin bitince elle silinebilir.
