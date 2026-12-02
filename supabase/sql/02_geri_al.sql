-- =====================================================================
-- 02_geri_al.sql  —  02_silme_senkronu.sql'i geri alır.
-- Tek transaction. SELECT politikaları 02'den önceki ifadelerine döner,
-- temizleme tetikleyicileri kaldırılır.
--
-- Bilerek GERİ ALINMAYANLAR:
--  * public.silinen_mesaj_arsivi tablosu ve içindekiler: silinmiş mesajların
--    tek kopyası burada. Silmek isterseniz en alttaki satırı bilinçli çalıştırın.
--  * Temizlenmiş silinmiş mesajların içeriği messages/direct_messages'a geri
--    yazılmaz: politika "NOT is_deleted" şartına döndüğü için zaten kimse
--    görmez. Gerekirse içerik arşivden okunur.
-- =====================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('censal_yedek.kayit') IS NULL
     OR NOT EXISTS (SELECT 1 FROM censal_yedek.kayit WHERE adim = '02' AND tur = 'politika') THEN
    RAISE EXCEPTION '02_geri_al: 02 politika yedeği bulunamadı (02 hiç uygulanmamış olabilir)';
  END IF;
END
$$;

-- 1. Politikaları orijinal ifadelerine döndür
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT veri FROM censal_yedek.kayit WHERE adim = '02' AND tur = 'politika' LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)',
                   r.veri->>'politika', r.veri->>'tablo', r.veri->>'qual');
  END LOOP;
END
$$;

-- 2. Tetikleyiciler ve fonksiyonları
DROP TRIGGER IF EXISTS zz_messages_silineni_temizle ON public.messages;
DROP TRIGGER IF EXISTS zz_direct_messages_silineni_temizle ON public.direct_messages;
DROP FUNCTION IF EXISTS public.messages_silineni_temizle();
DROP FUNCTION IF EXISTS public.direct_messages_silineni_temizle();

-- 3. Doğrulama
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public' AND tablename IN ('messages', 'direct_messages')
        AND cmd = 'SELECT' AND qual LIKE '((NOT is_deleted) AND %') <> 2 THEN
    RAISE EXCEPTION '02_geri_al doğrulama: politikalar eski haline dönmedi';
  END IF;
END
$$;

DELETE FROM censal_yedek.kayit WHERE adim = '02';

COMMIT;

-- İSTEĞE BAĞLI (geri dönüşü yok, arşivdeki tüm içerik silinir):
-- DROP TABLE public.silinen_mesaj_arsivi;
