-- =====================================================================
-- 02b_silme_politika.sql  (silme senkronu, 2. aşama)
-- SELECT politikalarından sadece "NOT is_deleted" şartını kaldırır. Böylece
-- silme UPDATE'i (is_deleted = true, içerik boş) Realtime ile karşı tarafa ulaşır.
--
-- ÖNCE 02a_silme_hazirlik.sql uygulanmış ve COMMIT edilmiş olmalı:
--   * REPLICA IDENTITY DEFAULT (realtime "old" kaydı eski içeriği taşımasın),
--   * temizleme tetikleyicileri + eski silinmiş mesajların temizliği,
--   * DM alıcı koruması.
-- Bu dosya bunları kontrol eder; biri eksikse hiçbir şey değiştirmeden durur.
-- 02a'dan sonra 1-2 dakika bekleyin.
--
-- Tek transaction, tekrar çalıştırılabilir.
-- Geri alma: 02_geri_al.sql
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. Ön koşullar: 02a tamam mı?
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('censal_yedek.kayit') IS NULL
     OR NOT EXISTS (SELECT 1 FROM censal_yedek.kayit WHERE adim = '02' AND tur = 'replica_identity') THEN
    RAISE EXCEPTION '02b: 02a yedeği yok. Önce 02a_silme_hazirlik.sql çalıştırın.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_class
             WHERE oid IN ('public.messages'::regclass, 'public.direct_messages'::regclass)
               AND relreplident = 'f') THEN
    RAISE EXCEPTION '02b: REPLICA IDENTITY hâlâ FULL. Silinmiş mesajın eski içeriği realtime ile sızar; önce 02a.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.messages'::regclass
                   AND tgname = 'zz_messages_silineni_temizle' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.direct_messages'::regclass
                   AND tgname = 'zz_direct_messages_silineni_temizle' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.direct_messages'::regclass
                   AND tgname = 'a_direct_messages_alici_korumasi' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '02b: 02a tetikleyicileri eksik. Önce 02a_silme_hazirlik.sql.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.messages
             WHERE is_deleted AND (coalesce(body, '') <> '' OR media_key IS NOT NULL OR caption IS NOT NULL
                                   OR lat IS NOT NULL OR lng IS NOT NULL OR duration_sec IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.direct_messages
             WHERE is_deleted AND (coalesce(body, '') <> '' OR media_key IS NOT NULL
                                   OR lat IS NOT NULL OR lng IS NOT NULL OR duration_sec IS NOT NULL)) THEN
    RAISE EXCEPTION '02b: içeriği temizlenmemiş silinmiş mesaj var. 02a''yı tekrar çalıştırın.';
  END IF;
END
$$;

-- ---------------------------------------------------------------------
-- 2. SELECT politikalarından sadece "NOT is_deleted" şartını kaldır
--    (orijinal ifade yedeklenir; geri al aynen geri koyar)
-- ---------------------------------------------------------------------
DO $$
DECLARE
  r       record;
  v_onek  constant text := '((NOT is_deleted) AND ';
  v_yeni  text;
BEGIN
  FOR r IN
    SELECT tablename, policyname, qual
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('messages', 'direct_messages')
      AND cmd = 'SELECT'
      AND left(qual, length(v_onek)) = v_onek
  LOOP
    INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
    VALUES ('02', 'politika', r.tablename || '.' || r.policyname,
            jsonb_build_object('tablo', r.tablename, 'politika', r.policyname, 'qual', r.qual))
    ON CONFLICT DO NOTHING;

    -- "((NOT is_deleted) AND X AND Y)"  ->  "(X AND Y)"
    -- Diğer şartlar (katılımcı olma, engelleme, abonelik) aynen kalır.
    v_yeni := '(' || substr(r.qual, length(v_onek) + 1);
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', r.policyname, r.tablename, v_yeni);
    RAISE NOTICE '02b: % politikası gevşetildi: %', r.policyname, v_yeni;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------
-- 3. Doğrulama
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies
             WHERE schemaname = 'public' AND tablename IN ('messages', 'direct_messages')
               AND cmd = 'SELECT' AND qual LIKE '%NOT is_deleted%') THEN
    RAISE EXCEPTION '02b doğrulama: hâlâ "NOT is_deleted" içeren SELECT politikası var';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM censal_yedek.kayit WHERE adim = '02' AND tur = 'politika') THEN
    RAISE EXCEPTION '02b doğrulama: politika yedeği alınmadı';
  END IF;
END
$$;

COMMIT;
