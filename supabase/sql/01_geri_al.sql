-- =====================================================================
-- 01_geri_al.sql  —  01_profiles_gizlilik.sql'i geri alır.
-- Tek transaction. 01'in aldığı yedekler (censal_yedek.kayit) kullanılır.
-- DİKKAT: Geri alındığında telefonlar ve push token'lar yeniden herkese
-- açık hale gelir (KVKK riski geri döner). Sadece uygulama kırıldıysa kullanın.
-- Yeni uygulama/admin sürümü geri alma sonrasında da çalışır (geri dönüş yolları var).
-- =====================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('censal_yedek.kayit') IS NULL
     OR NOT EXISTS (SELECT 1 FROM censal_yedek.kayit WHERE adim = '01') THEN
    RAISE EXCEPTION '01_geri_al: 01 yedeği bulunamadı (01 hiç uygulanmamış olabilir)';
  END IF;
END
$$;

-- 1. Telefonları profiles.phone'a geri yaz (önce tetikleyiciyi kaldır, yoksa tekrar taşır)
DROP TRIGGER IF EXISTS zz_profiles_telefonu_ayir ON public.profiles;

DO $$
BEGIN
  IF to_regclass('public.profile_private') IS NOT NULL THEN
    UPDATE public.profiles p
       SET phone = pp.phone
      FROM public.profile_private pp
     WHERE pp.user_id = p.id
       AND pp.phone IS NOT NULL;
  END IF;
END
$$;

-- 2. 01'in eklediği nesneler
DROP VIEW IF EXISTS public.admin_profiles;
DROP FUNCTION IF EXISTS public.get_my_profile_private();
DROP FUNCTION IF EXISTS public.profiles_telefonu_ayir();
DROP TABLE IF EXISTS public.profile_private;
DROP TABLE IF EXISTS public.telefon_sorgu_kaydi;

-- 3. get_callable_phone'un orijinal tanımı
DO $$
DECLARE
  v_tanim text;
BEGIN
  SELECT veri->>'tanim' INTO v_tanim
  FROM censal_yedek.kayit
  WHERE adim = '01' AND tur = 'fonksiyon_tanim' AND nesne = 'public.get_callable_phone(uuid)';
  IF v_tanim IS NOT NULL THEN
    EXECUTE v_tanim;   -- pg_get_functiondef çıktısı: CREATE OR REPLACE FUNCTION ...
  END IF;
END
$$;

-- 4. search_path: 01'in eklediği ayarları kaldır
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT nesne FROM censal_yedek.kayit WHERE adim = '01' AND tur = 'search_path' LOOP
    IF to_regprocedure(r.nesne) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s RESET search_path', r.nesne);
    END IF;
  END LOOP;
END
$$;

-- 5. Fonksiyon EXECUTE yetkilerini aynen geri yükle
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT nesne, veri FROM censal_yedek.kayit WHERE adim = '01' AND tur = 'fonksiyon_acl' LOOP
    IF to_regprocedure(r.nesne) IS NOT NULL THEN
      PERFORM censal_yedek.acl_geri_yukle('FUNCTION', r.nesne, r.veri->>'acl', (r.veri->>'sahip')::oid);
    END IF;
  END LOOP;
END
$$;

-- 6. profiles tablo yetkileri: sütun bazlı SELECT'leri kaldır, tablo ACL'ini geri yükle
DO $$
DECLARE
  v_sutunlar text;
  v_veri     jsonb;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_sutunlar
  FROM pg_attribute
  WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE format('REVOKE SELECT (%s) ON public.profiles FROM anon, authenticated', v_sutunlar);

  SELECT veri INTO v_veri FROM censal_yedek.kayit
  WHERE adim = '01' AND tur = 'tablo_acl' AND nesne = 'public.profiles';
  PERFORM censal_yedek.acl_geri_yukle('TABLE', 'public.profiles', v_veri->>'acl', (v_veri->>'sahip')::oid);
END
$$;

-- 7. Doğrulama
DO $$
BEGIN
  IF NOT has_column_privilege('authenticated', 'public.profiles', 'push_token', 'SELECT') THEN
    RAISE EXCEPTION '01_geri_al doğrulama: profiles SELECT yetkisi geri gelmedi';
  END IF;
END
$$;

-- 8. 01 yedeklerini temizle (01 yeniden uygulanırsa güncel hal yedeklensin)
DELETE FROM censal_yedek.kayit WHERE adim = '01';

COMMIT;
