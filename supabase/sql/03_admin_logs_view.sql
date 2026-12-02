-- =====================================================================
-- 03_admin_logs_view.sql  —  İSTEĞE BAĞLI
-- Sadece 00_on_kontrol.sql'de "I2 admin_logs_view | is_admin filtresi var mı"
-- satırı "false" çıkarsa uygulayın.
--
-- Sebep: admin_logs_view auth.users'ı join'liyor (admin e-postası) ve hedef
-- kullanıcının adını gösteriyor. View'lar varsayılan olarak sahibinin
-- yetkisiyle çalıştığı için RLS'yi atlar; içinde is_admin() filtresi yoksa
-- giriş yapmış her kullanıcı tüm admin kayıtlarını ve e-postaları okuyabilir.
--
-- Yapılan: view'a doğrudan erişim kapatılır, admin paneli kayıtları
-- is_admin() kontrollü admin_get_logs() RPC'si ile okur. Yeni admin paneli
-- önce RPC'yi, olmazsa view'ı, o da olmazsa admin_logs tablosunu dener;
-- bu yüzden bu dosya uygulanmasa da panel çalışır.
-- Tek transaction, tekrar çalıştırılabilir. Geri alma: 03_geri_al.sql
-- =====================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS censal_yedek;
REVOKE ALL ON SCHEMA censal_yedek FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS censal_yedek.kayit (
  adim    text        NOT NULL,
  tur     text        NOT NULL,
  nesne   text        NOT NULL,
  veri    jsonb,
  alindi  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (adim, tur, nesne)
);
REVOKE ALL ON censal_yedek.kayit FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF to_regclass('public.admin_logs_view') IS NULL THEN
    RAISE EXCEPTION '03: public.admin_logs_view bulunamadı';
  END IF;
  IF to_regprocedure('censal_yedek.acl_geri_yukle(text,text,text,oid)') IS NULL THEN
    RAISE EXCEPTION '03: önce 01_profiles_gizlilik.sql uygulanmalı (geri alma yardımcısı orada tanımlı)';
  END IF;
END
$$;

INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
SELECT '03', 'tablo_acl', 'public.admin_logs_view', jsonb_build_object('acl', c.relacl::text, 'sahip', c.relowner)
FROM pg_class c
WHERE c.oid = 'public.admin_logs_view'::regclass
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.admin_get_logs(p_limit integer DEFAULT 100)
RETURNS SETOF public.admin_logs_view
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Yetkisiz işlem' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT *
    FROM public.admin_logs_view
    ORDER BY created_at DESC NULLS LAST
    LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
END
$$;
REVOKE ALL ON FUNCTION public.admin_get_logs(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_logs(integer) TO authenticated, service_role;

REVOKE ALL ON public.admin_logs_view FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_logs_view TO service_role;

COMMIT;
