-- =====================================================================
-- 02a_silme_hazirlik.sql  (silme senkronu, 1. aşama)
-- Silinen oda (messages) ve DM (direct_messages) mesajlarının diğer
-- kullanıcılara realtime ile ulaşması için hazırlık. Bu dosya politikaya
-- DOKUNMAZ: silinmiş satırlar hâlâ kimseye görünmez, realtime olaylar düşer.
-- Politika gevşetme 02b_silme_politika.sql'de, ayrı transaction'da.
-- Tek transaction, tekrar çalıştırılabilir. 01'den bağımsızdır.
-- Geri alma: 02_geri_al.sql (02a ve 02b'nin ikisini de geri alır)
--
-- Bu aşamada yapılanlar:
--   1. messages ve direct_messages REPLICA IDENTITY FULL -> DEFAULT.
--      Neden: Realtime, RLS açık olsa bile UPDATE olayının "old" kaydında
--      eski satırın seçilebilir sütunlarının tamamını gönderir (sadece DELETE'te
--      birincil anahtara indirir). FULL'da WAL eski satırı tam taşıdığı için
--      silme UPDATE'i, silinmeden önceki body/media_key/konumu "old" içinde
--      yayınlardı. DEFAULT'ta "old" sadece birincil anahtarı taşır.
--      İstemci (main ve duzeltmeler sürümleri) payload.old'u yalnızca DELETE
--      olayında id için kullanıyor; UPDATE filtreleri (city_id=eq.X,
--      conversation_id=eq.X) "new" kaydına göre çalışır, etkilenmez.
--   2. DM alıcı koruması: alıcı, gönderenin mesajında read_at dışında bir şey
--      değiştiremez (WITH CHECK'i olmayan "dm okundu guncelle" politikası
--      yüzünden mesajı değiştirip silebiliyordu).
--   3. Silinen mesaj arşivi + temizleme tetikleyicileri.
--   4. Daha önce silinmiş mesajların arşivlenip temizlenmesi.
-- =====================================================================
--
-- SORUN: Silme "is_deleted = true" UPDATE'i ile yapılıyor. SELECT politikaları
-- "NOT is_deleted" şartı içerdiği için Realtime güncellenmiş satırı karşı
-- tarafa göndermiyor (karşı taraf satırı artık göremiyor). Mesaj diğer
-- telefonlarda ancak sayfa yenilenince kayboluyor.
--
-- DEĞERLENDİRİLEN SEÇENEKLER:
--  a) Gerçek DELETE: Realtime DELETE olayında, RLS açıkken eski kayıt sadece
--     birincil anahtarı içerir; city_id/conversation_id filtreli abonelikler
--     bu olayı güvenilir biçimde eşleyemez. Ayrıca reply_to, pinned_listings,
--     reports gibi referanslar kırılır ve şikayet incelemesi için kanıt kaybolur.
--  b) SEÇİLEN: Silmede içerik temizlenir (body = '', medya/konum/süre NULL),
--     orijinal içerik admin'e özel bir arşive kopyalanır, SELECT politikalarından
--     sadece "NOT is_deleted" şartı kaldırılır. Böylece:
--       * Realtime "is_deleted = true" içeren UPDATE'i karşı tarafa iletir
--         (mevcut ve eski uygulama sürümleri bu olayda mesajı listeden siliyor).
--       * Görünür hale gelen silinmiş satırlarda içerik yoktur. REPLICA IDENTITY
--         DEFAULT'a alındığı için realtime UPDATE olayının "old" kaydı da sadece
--         birincil anahtarı taşır (FULL'da eski içeriği taşırdı, bkz. yukarıda 1).
--       * Oda politikasındaki engelleme/abonelik şartları aynen kalır.
--       * Admin, şikayet edilen silinmiş mesajın içeriğini arşivden görür.
--       * İstemci listeleri zaten ".eq('is_deleted', false)" ile çekiliyor.
--     Temizleme bir tetikleyiciyle yapılır; delete_room_message,
--     delete_direct_message, uygulamadaki doğrudan UPDATE ve admin panelindeki
--     silme yollarının hepsi otomatik kapsanır, fonksiyon gövdelerine dokunulmaz.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 0. Yedek alanı (01 ile aynı; 02 tek başına da uygulanabilsin)
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- 1. Ön koşullar
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_sayi int;
BEGIN
  SELECT count(*) INTO v_sayi
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('messages', 'direct_messages')
    AND cmd = 'SELECT'
    AND left(qual, length('((NOT is_deleted) AND ')) = '((NOT is_deleted) AND ';

  -- İlk çalıştırmada 2 politika (mesaj okuma, dm oku) bulunmalı.
  -- 02b uygulandıktan sonra tekrar çalıştırılırsa 0 bulunur ama yedek kaydı vardır.
  IF v_sayi <> 2 AND NOT EXISTS (SELECT 1 FROM censal_yedek.kayit WHERE adim = '02' AND tur = 'politika') THEN
    RAISE EXCEPTION '02a: "((NOT is_deleted) AND ..." ile başlayan 2 SELECT politikası bekleniyordu, bulunan: %. 00_on_kontrol J bölümüne bakın.', v_sayi;
  END IF;

  -- REPLICA IDENTITY DEFAULT birincil anahtar ister; yoksa yayındaki tabloda
  -- UPDATE/DELETE hata verir.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.messages'::regclass AND contype = 'p')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.direct_messages'::regclass AND contype = 'p') THEN
    RAISE EXCEPTION '02a: messages ya da direct_messages tablosunda birincil anahtar yok; REPLICA IDENTITY DEFAULT kullanılamaz';
  END IF;
END
$$;

-- ---------------------------------------------------------------------
-- 1b. REPLICA IDENTITY: FULL -> DEFAULT (önceki değer yedeklenir)
--     Temizlikten (4. adım) ÖNCE yapılmalı: temizliğin ürettiği UPDATE olayları
--     "old" içinde eski içeriği taşımasın.
-- ---------------------------------------------------------------------
INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
SELECT '02', 'replica_identity', format('%I.%I', n.nspname, c.relname), jsonb_build_object('deger', c.relreplident::text)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.oid IN ('public.messages'::regclass, 'public.direct_messages'::regclass)
ON CONFLICT DO NOTHING;

ALTER TABLE public.messages REPLICA IDENTITY DEFAULT;
ALTER TABLE public.direct_messages REPLICA IDENTITY DEFAULT;

-- ---------------------------------------------------------------------
-- 1c. DM alıcı koruması
--     "dm okundu guncelle" politikası alıcıya UPDATE izni veriyor ama WITH CHECK
--     yok; alıcı gönderenin mesajını değiştirip silebiliyordu (02 sonrası bu sahte
--     içerik arşive "orijinal" diye geçerdi).
--     Kural: istemci doğrudan tabloya yazıyorsa (rol authenticated/anon) ve
--     mesajın göndereni değilse ve admin değilse, read_at dışında hiçbir sütun
--     değişemez.
--     SECURITY DEFINER RPC'ler (mark_conversation_as_read, delete_direct_message,
--     clear_conversation, delete_conversation) sahibinin rolüyle çalıştığı için
--     current_user authenticated olmaz; bunlar etkilenmez. Bu yüzden fonksiyon
--     bilerek SECURITY INVOKER.
--     "a_" öneki: diğer BEFORE tetikleyicilerinden (dm_guard vb.) önce çalışsın,
--     onların yaptığı değişiklikler karşılaştırmayı bozmasın.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.direct_messages_alici_korumasi()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND auth.uid() IS DISTINCT FROM OLD.sender_id
     AND NOT coalesce(public.is_admin(), false)
     AND (to_jsonb(NEW) - 'read_at') IS DISTINCT FROM (to_jsonb(OLD) - 'read_at') THEN
    RAISE EXCEPTION 'DM_SADECE_OKUNDU: Karşı tarafın mesajında sadece okundu bilgisi değiştirilebilir.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.direct_messages_alici_korumasi() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a_direct_messages_alici_korumasi ON public.direct_messages;
CREATE TRIGGER a_direct_messages_alici_korumasi
  BEFORE UPDATE ON public.direct_messages
  FOR EACH ROW EXECUTE FUNCTION public.direct_messages_alici_korumasi();

-- ---------------------------------------------------------------------
-- 2. Silinen mesaj arşivi (sadece admin okur; istemci yazamaz)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.silinen_mesaj_arsivi (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kaynak           text        NOT NULL CHECK (kaynak IN ('messages', 'direct_messages')),
  mesaj_id         text        NOT NULL,
  kullanici_id     uuid,                     -- mesajın sahibi
  icerik           jsonb       NOT NULL,     -- silinmeden önceki satırın tamamı
  silen_kullanici  uuid,                     -- auth.uid(); SQL editöründen ise NULL
  silindi_at       timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.silinen_mesaj_arsivi IS
  'Silinen mesajların orijinal içeriği (şikayet/moderasyon için). Sadece admin okur. Saklama süresi için README''ye bakın.';
CREATE INDEX IF NOT EXISTS silinen_mesaj_arsivi_mesaj_idx ON public.silinen_mesaj_arsivi (kaynak, mesaj_id);

ALTER TABLE public.silinen_mesaj_arsivi ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.silinen_mesaj_arsivi FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.silinen_mesaj_arsivi TO authenticated;      -- RLS: sadece admin satır görür
GRANT ALL ON public.silinen_mesaj_arsivi TO service_role;

DROP POLICY IF EXISTS "arsiv admin okur" ON public.silinen_mesaj_arsivi;
CREATE POLICY "arsiv admin okur" ON public.silinen_mesaj_arsivi
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

-- ---------------------------------------------------------------------
-- 3. Temizleme tetikleyicileri
--    * false -> true: içeriği arşive kopyala, satırdaki içeriği temizle.
--    * Zaten silinmiş satır: içerik geri yazılamaz, silme geri alınamaz
--      (giriş yapmış kullanıcı için; SQL editörü/service_role hariç).
--      Not: DM okundu bilgisi (read_at) güncellemesi silinmiş satırda da çalışır.
--    "zz_" öneki: messages_guard/dm_guard gibi tetikleyicilerden sonra çalışır.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.messages_silineni_temizle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF coalesce(OLD.is_deleted, false) THEN
    -- Uygulama kullanıcısı (admin dahil) silinmiş mesajı geri getiremez/dolduramaz.
    -- auth.uid() NULL ise (SQL editörü, service_role) dokunulmaz: 4. adımdaki temizlik bu yolla çalışır.
    IF auth.uid() IS NOT NULL THEN
      NEW.is_deleted   := true;
      NEW.body         := OLD.body;
      NEW.media_key    := OLD.media_key;
      NEW.caption      := OLD.caption;
      NEW.lat          := OLD.lat;
      NEW.lng          := OLD.lng;
      NEW.duration_sec := OLD.duration_sec;
    END IF;
  ELSIF coalesce(NEW.is_deleted, false) THEN
    INSERT INTO public.silinen_mesaj_arsivi (kaynak, mesaj_id, kullanici_id, icerik, silen_kullanici)
    VALUES ('messages', OLD.id::text, OLD.user_id, to_jsonb(OLD), auth.uid());

    NEW.body         := CASE WHEN OLD.body IS NULL THEN NULL ELSE '' END;   -- NOT NULL olabilir
    NEW.media_key    := NULL;
    NEW.caption      := NULL;
    NEW.lat          := NULL;
    NEW.lng          := NULL;
    NEW.duration_sec := NULL;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.messages_silineni_temizle() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.direct_messages_silineni_temizle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF coalesce(OLD.is_deleted, false) THEN
    IF auth.uid() IS NOT NULL THEN
      NEW.is_deleted   := true;
      NEW.body         := OLD.body;
      NEW.media_key    := OLD.media_key;
      NEW.lat          := OLD.lat;
      NEW.lng          := OLD.lng;
      NEW.duration_sec := OLD.duration_sec;
    END IF;
  ELSIF coalesce(NEW.is_deleted, false) THEN
    INSERT INTO public.silinen_mesaj_arsivi (kaynak, mesaj_id, kullanici_id, icerik, silen_kullanici)
    VALUES ('direct_messages', OLD.id::text, OLD.sender_id, to_jsonb(OLD), auth.uid());

    NEW.body         := CASE WHEN OLD.body IS NULL THEN NULL ELSE '' END;
    NEW.media_key    := NULL;
    NEW.lat          := NULL;
    NEW.lng          := NULL;
    NEW.duration_sec := NULL;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.direct_messages_silineni_temizle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_messages_silineni_temizle ON public.messages;
CREATE TRIGGER zz_messages_silineni_temizle
  BEFORE UPDATE ON public.messages
  FOR EACH ROW
  WHEN (OLD.is_deleted IS TRUE OR NEW.is_deleted IS TRUE)
  EXECUTE FUNCTION public.messages_silineni_temizle();

DROP TRIGGER IF EXISTS zz_direct_messages_silineni_temizle ON public.direct_messages;
CREATE TRIGGER zz_direct_messages_silineni_temizle
  BEFORE UPDATE ON public.direct_messages
  FOR EACH ROW
  WHEN (OLD.is_deleted IS TRUE OR NEW.is_deleted IS TRUE)
  EXECUTE FUNCTION public.direct_messages_silineni_temizle();

-- ---------------------------------------------------------------------
-- 4. Daha önce silinmiş mesajlar: politika gevşemeden ÖNCE arşivle ve temizle
--    (yoksa eski silinmiş mesajların içeriği görünür hale gelirdi)
-- ---------------------------------------------------------------------
INSERT INTO public.silinen_mesaj_arsivi (kaynak, mesaj_id, kullanici_id, icerik, silen_kullanici)
SELECT 'messages', m.id::text, m.user_id, to_jsonb(m), NULL
FROM public.messages m
WHERE m.is_deleted
  AND NOT EXISTS (SELECT 1 FROM public.silinen_mesaj_arsivi a
                  WHERE a.kaynak = 'messages' AND a.mesaj_id = m.id::text);

UPDATE public.messages
   SET body         = CASE WHEN body IS NULL THEN NULL ELSE '' END,
       media_key    = NULL,
       caption      = NULL,
       lat          = NULL,
       lng          = NULL,
       duration_sec = NULL
 WHERE is_deleted
   AND (coalesce(body, '') <> '' OR media_key IS NOT NULL OR caption IS NOT NULL
        OR lat IS NOT NULL OR lng IS NOT NULL OR duration_sec IS NOT NULL);

INSERT INTO public.silinen_mesaj_arsivi (kaynak, mesaj_id, kullanici_id, icerik, silen_kullanici)
SELECT 'direct_messages', d.id::text, d.sender_id, to_jsonb(d), NULL
FROM public.direct_messages d
WHERE d.is_deleted
  AND NOT EXISTS (SELECT 1 FROM public.silinen_mesaj_arsivi a
                  WHERE a.kaynak = 'direct_messages' AND a.mesaj_id = d.id::text);

UPDATE public.direct_messages
   SET body         = CASE WHEN body IS NULL THEN NULL ELSE '' END,
       media_key    = NULL,
       lat          = NULL,
       lng          = NULL,
       duration_sec = NULL
 WHERE is_deleted
   AND (coalesce(body, '') <> '' OR media_key IS NOT NULL
        OR lat IS NOT NULL OR lng IS NOT NULL OR duration_sec IS NOT NULL);

-- ---------------------------------------------------------------------
-- 5. Son doğrulama (politika bu dosyada DEĞİŞMEZ; 02b'de değişir)
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class
             WHERE oid IN ('public.messages'::regclass, 'public.direct_messages'::regclass)
               AND relreplident = 'f') THEN
    RAISE EXCEPTION '02a doğrulama: REPLICA IDENTITY hâlâ FULL';
  END IF;
  IF EXISTS (SELECT 1 FROM public.messages
             WHERE is_deleted AND (coalesce(body, '') <> '' OR media_key IS NOT NULL OR caption IS NOT NULL
                                   OR lat IS NOT NULL OR lng IS NOT NULL OR duration_sec IS NOT NULL)) THEN
    RAISE EXCEPTION '02a doğrulama: içeriği temizlenmemiş silinmiş oda mesajı var';
  END IF;
  IF EXISTS (SELECT 1 FROM public.direct_messages
             WHERE is_deleted AND (coalesce(body, '') <> '' OR media_key IS NOT NULL
                                   OR lat IS NOT NULL OR lng IS NOT NULL OR duration_sec IS NOT NULL)) THEN
    RAISE EXCEPTION '02a doğrulama: içeriği temizlenmemiş silinmiş DM var';
  END IF;
END
$$;

COMMIT;

-- Sonraki adım: 1-2 dakika bekleyin (Realtime bu transaction'ın WAL'ını işlesin),
-- uygulamada silme ve DM okundu bilgisini deneyin, sonra 02b_silme_politika.sql.
