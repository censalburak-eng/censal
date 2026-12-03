-- =====================================================================
-- 03_geri_al.sql  —  03_admin_logs_view.sql'i geri alır.
-- =====================================================================

BEGIN;

DO $$
DECLARE
  v_veri jsonb;
BEGIN
  SELECT veri INTO v_veri FROM censal_yedek.kayit
  WHERE adim = '03' AND tur = 'tablo_acl' AND nesne = 'public.admin_logs_view';
  IF v_veri IS NULL THEN
    RAISE EXCEPTION '03_geri_al: 03 yedeği bulunamadı';
  END IF;
  PERFORM censal_yedek.acl_geri_yukle('TABLE', 'public.admin_logs_view', v_veri->>'acl', (v_veri->>'sahip')::oid);
END
$$;

DROP FUNCTION IF EXISTS public.admin_get_logs(integer);

DELETE FROM censal_yedek.kayit WHERE adim = '03';

COMMIT;
