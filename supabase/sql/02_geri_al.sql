-- =====================================================================
-- 02_geri_al.sql  —  02a_silme_hazirlik.sql ve 02b_silme_politika.sql'i geri alır.
-- Tek transaction. Sadece 02a uygulanmışsa da çalışır (politika yedeği yoksa
-- politikalara dokunmaz).
--   * SELECT politikaları 02b'den önceki ifadelerine döner,
--   * REPLICA IDENTITY 02a'dan önceki değerine döner (yedekten),
--   * temizleme tetikleyicileri ve DM alıcı koruması kaldırılır.
--
-- Bilerek GERİ ALINMAYANLAR:
--  * public.silinen_mesaj_arsivi tablosu ve içindekiler: silinmiş mesajların
--    tek kopyası burada. Silmek isterseniz en alttaki satırı bilinçli çalıştırın.
--  * Temizlenmiş silinmiş mesajların içeriği messages/direct_messages'a geri
--    yazılmaz: politika "NOT is_deleted" şartına döndüğü için zaten kimse
--    görmez. Gerekirse içerik arşivden okunur.
--
-- DİKKAT: Politikalar geri dönünce silme yine sadece sayfa yenilenince görünür.
-- DM alıcı koruması kaldırılınca alıcı yine karşı tarafın mesajını değiştirebilir.
-- Sadece uygulama kırıldıysa kullanın.
-- =====================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('censal_yedek.kayit') IS NULL
     OR NOT EXISTS (SELECT 1 FROM censal_yedek.kayit WHERE adim = '02') THEN
    RAISE EXCEPTION '02_geri_al: 02 yedeği bulunamadı (02a hiç uygulanmamış olabilir)';
  END IF;
END
$$;

-- 1. Politikaları orijinal ifadelerine döndür (02b uygulanmışsa)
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
DROP TRIGGER IF EXISTS a_direct_messages_alici_korumasi ON public.direct_messages;
DROP FUNCTION IF EXISTS public.messages_silineni_temizle();
DROP FUNCTION IF EXISTS public.direct_messages_silineni_temizle();
DROP FUNCTION IF EXISTS public.direct_messages_alici_korumasi();

-- 3. REPLICA IDENTITY'yi önceki değerine döndür
--    d = DEFAULT, f = FULL, n = NOTHING. 'i' (USING INDEX) beklenmiyor;
--    gelirse dokunulmaz ve uyarı verilir.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT nesne, veri->>'deger' AS deger FROM censal_yedek.kayit
           WHERE adim = '02' AND tur = 'replica_identity' LOOP
    IF to_regclass(r.nesne) IS NULL THEN
      CONTINUE;
    END IF;
    IF r.deger = 'f' THEN
      EXECUTE format('ALTER TABLE %s REPLICA IDENTITY FULL', r.nesne);
    ELSIF r.deger = 'd' THEN
      EXECUTE format('ALTER TABLE %s REPLICA IDENTITY DEFAULT', r.nesne);
    ELSIF r.deger = 'n' THEN
      EXECUTE format('ALTER TABLE %s REPLICA IDENTITY NOTHING', r.nesne);
    ELSE
      RAISE WARNING '02_geri_al: % için REPLICA IDENTITY değeri "%" elle geri yüklenmeli', r.nesne, r.deger;
    END IF;
  END LOOP;
END
$$;

-- 4. Doğrulama
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM censal_yedek.kayit WHERE adim = '02' AND tur = 'politika')
     AND (SELECT count(*) FROM pg_policies
          WHERE schemaname = 'public' AND tablename IN ('messages', 'direct_messages')
            AND cmd = 'SELECT' AND qual LIKE '((NOT is_deleted) AND %') <> 2 THEN
    RAISE EXCEPTION '02_geri_al doğrulama: politikalar eski haline dönmedi';
  END IF;
  IF EXISTS (SELECT 1 FROM censal_yedek.kayit k
             JOIN pg_class c ON c.oid = to_regclass(k.nesne)
             WHERE k.adim = '02' AND k.tur = 'replica_identity'
               AND k.veri->>'deger' IN ('d', 'f', 'n')
               AND c.relreplident::text <> k.veri->>'deger') THEN
    RAISE EXCEPTION '02_geri_al doğrulama: REPLICA IDENTITY eski değerine dönmedi';
  END IF;
END
$$;

DELETE FROM censal_yedek.kayit WHERE adim = '02';

COMMIT;

-- İSTEĞE BAĞLI (geri dönüşü yok, arşivdeki tüm içerik silinir):
-- DROP TABLE public.silinen_mesaj_arsivi;
