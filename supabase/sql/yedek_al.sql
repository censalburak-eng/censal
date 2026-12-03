-- =====================================================================
-- yedek_al.sql — 01'den ÖNCE çalıştırılır. Sadece EKLER, mevcut hiçbir şeyi değiştirmez.
-- profiles tablosunun tam kopyasını ve public şemasındaki politika, fonksiyon ve
-- tablo yetkilerinin anlık görüntüsünü censal_yedek şemasına alır.
-- censal_yedek API'ye açık değildir (sadece public şeması açık); anon/authenticated
-- yetkileri ayrıca kaldırılır. Kopyada telefon numaraları vardır: işiniz bitince
-- (ör. 30 gün sonra) DROP TABLE ile silin.
-- Tekrar çalıştırılırsa kopyalar tazelenmez, mevcutlar korunur (IF NOT EXISTS).
-- =====================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS censal_yedek;
REVOKE ALL ON SCHEMA censal_yedek FROM PUBLIC, anon, authenticated;

-- 1. profiles tam kopya
CREATE TABLE IF NOT EXISTS censal_yedek.profiles_20261203 AS
  SELECT * FROM public.profiles;

-- 2. public şemasındaki bütün politikalar
CREATE TABLE IF NOT EXISTS censal_yedek.politikalar_20261203 AS
  SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
  FROM pg_policies
  WHERE schemaname = 'public';

-- 3. public şemasındaki bütün fonksiyonlar (tanım + yetki + ayar)
CREATE TABLE IF NOT EXISTS censal_yedek.fonksiyonlar_20261203 AS
  SELECT p.oid::regprocedure::text   AS imza,
         pg_get_functiondef(p.oid)   AS tanim,
         p.proacl::text              AS acl,
         p.proconfig                 AS ayar,
         p.prosecdef                 AS secdef
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prokind = 'f';

-- 4. public şemasındaki tablo/view yetkileri, seçenekleri ve REPLICA IDENTITY
CREATE TABLE IF NOT EXISTS censal_yedek.tablolar_20261203 AS
  SELECT c.oid::regclass::text   AS nesne,
         c.relkind::text         AS tur,
         c.relacl::text          AS acl,
         c.reloptions            AS secenek,
         c.relreplident::text    AS replica_identity,
         CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) END AS view_tanim
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm', 'p');

-- 5. Sütun düzeyi yetkiler (profiles)
CREATE TABLE IF NOT EXISTS censal_yedek.sutun_yetki_20261203 AS
  SELECT a.attname AS sutun, a.attacl::text AS acl
  FROM pg_attribute a
  WHERE a.attrelid = 'public.profiles'::regclass AND a.attnum > 0 AND NOT a.attisdropped;

-- Kopyalara istemci erişimi yok
REVOKE ALL ON censal_yedek.profiles_20261203,
              censal_yedek.politikalar_20261203,
              censal_yedek.fonksiyonlar_20261203,
              censal_yedek.tablolar_20261203,
              censal_yedek.sutun_yetki_20261203
  FROM PUBLIC, anon, authenticated;

-- Doğrulama: kopya satır sayısı canlıyla aynı olmalı
DO $$
BEGIN
  IF (SELECT count(*) FROM censal_yedek.profiles_20261203) <> (SELECT count(*) FROM public.profiles) THEN
    RAISE EXCEPTION 'yedek: profiles kopyası canlıyla aynı sayıda değil';
  END IF;
  IF has_table_privilege('authenticated', 'censal_yedek.profiles_20261203', 'SELECT')
     OR has_table_privilege('anon', 'censal_yedek.profiles_20261203', 'SELECT') THEN
    RAISE EXCEPTION 'yedek: kopya istemciye açık kaldı';
  END IF;
END
$$;

COMMIT;

SELECT 'profiles' AS kopya, (SELECT count(*) FROM censal_yedek.profiles_20261203) AS yedek, (SELECT count(*) FROM public.profiles) AS canli
UNION ALL SELECT 'politikalar', (SELECT count(*) FROM censal_yedek.politikalar_20261203), (SELECT count(*) FROM pg_policies WHERE schemaname = 'public')
UNION ALL SELECT 'fonksiyonlar', (SELECT count(*) FROM censal_yedek.fonksiyonlar_20261203), NULL
UNION ALL SELECT 'tablolar', (SELECT count(*) FROM censal_yedek.tablolar_20261203), NULL
UNION ALL SELECT 'telefonlu profil (yedekte)', (SELECT count(*) FROM censal_yedek.profiles_20261203 WHERE phone IS NOT NULL AND btrim(phone) <> ''), NULL;
