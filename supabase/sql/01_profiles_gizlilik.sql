-- =====================================================================
-- 01_profiles_gizlilik.sql
-- Telefon numarası ve push token sızıntısını kapatır (KVKK).
-- Tek transaction, tekrar çalıştırılabilir. Önce 00_on_kontrol.sql'e bakın.
-- Geri alma: 01_geri_al.sql
-- =====================================================================
--
-- NEDEN BU TASARIM?
-- * Push token: Uygulama push_token sütunlarını hiçbir yerde SELECT etmiyor,
--   sadece UPDATE ediyor; bildirimleri SECURITY DEFINER veritabanı
--   fonksiyonları (trg_notify_on_direct_message, send_expo_push, ...) gönderiyor.
--   Bu yüzden sütun yetkisiyle (REVOKE SELECT tablo / GRANT SELECT güvenli
--   sütunlar) kapatmak hiçbir sürümü kırmaz.
-- * Telefon: Aynı yöntem telefon için mağazadaki ESKİ uygulama sürümlerini
--   kilitlerdi: eski getProfile kendi profilini "... phone ..." ile okuyor;
--   sütun yetkisi kalkınca sorgu hata verir, uygulama profili yok sanıp
--   "profili tamamla" ekranına atar, oradaki upsert de ".select(... phone ...)"
--   yüzünden hata verir -> kullanıcı kilitlenir.
--   Bunun yerine telefon numarası RLS'siz, istemciye kapalı ayrı bir tabloya
--   (profile_private) taşınır ve profiles.phone her zaman NULL tutulur.
--   Sütun okunabilir kalır (eski sürümler hata almaz) ama içinde veri yoktur.
--   Eski sürümlerin profiles.phone'a yazdığı numara bir tetikleyiciyle
--   yakalanıp profile_private'a aktarılır.
--   Kendi numarası: get_my_profile_private() RPC'si. Admin: admin_profiles view'ı.
--   Arama için: get_callable_phone() (gizleme/engelleme kontrollü).
-- * profiles.phone'a NULL yazmak "değişiklik yok" demektir (eski sürümler
--   formu her kaydedişte phone gönderiyor). Numarayı silmek için boş metin ('')
--   yazılır; yeni istemci bunu yapıyor.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 0. Yedek alanı (PostgREST'e açık olmayan ayrı şema)
-- ---------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS censal_yedek;
REVOKE ALL ON SCHEMA censal_yedek FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS censal_yedek.kayit (
  adim    text        NOT NULL,   -- '01', '02', '03'
  tur     text        NOT NULL,   -- 'tablo_acl', 'fonksiyon_acl', 'fonksiyon_tanim', 'search_path', 'politika'
  nesne   text        NOT NULL,
  veri    jsonb,
  alindi  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (adim, tur, nesne)
);
REVOKE ALL ON censal_yedek.kayit FROM PUBLIC, anon, authenticated;

-- Geri alma dosyalarının kullandığı yardımcı: kaydedilmiş ACL'i aynen geri yükler.
CREATE OR REPLACE FUNCTION censal_yedek.acl_geri_yukle(p_tur text, p_nesne text, p_acl text, p_sahip oid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r       record;
  v_acl   aclitem[];
  v_hedef text;
BEGIN
  -- p_tur: 'FUNCTION' ya da 'TABLE'; p_acl NULL ise nesne varsayılan yetkilerdeydi.
  v_acl := coalesce(p_acl::aclitem[], acldefault(CASE WHEN p_tur = 'FUNCTION' THEN 'f' ELSE 'r' END::"char", p_sahip));
  EXECUTE format('REVOKE ALL ON %s %s FROM PUBLIC, anon, authenticated, service_role', p_tur, p_nesne);
  FOR r IN SELECT a.grantee, a.privilege_type FROM aclexplode(v_acl) a LOOP
    v_hedef := CASE WHEN r.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END;
    EXECUTE format('GRANT %s ON %s %s TO %s', r.privilege_type, p_tur, p_nesne, v_hedef);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION censal_yedek.acl_geri_yukle(text, text, text, oid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 1. Ön koşullar (beklenmeyen yapıda kendini durdurur, hiçbir şey değişmez)
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_view text;
BEGIN
  IF current_setting('server_version_num')::int < 150000 THEN
    RAISE EXCEPTION '01: PostgreSQL 15+ bekleniyordu, bulunan: %', current_setting('server_version');
  END IF;

  IF (SELECT atttypid FROM pg_attribute
      WHERE attrelid = 'public.profiles'::regclass AND attname = 'id' AND NOT attisdropped) <> 'uuid'::regtype THEN
    RAISE EXCEPTION '01: profiles.id uuid değil; 00_on_kontrol B bölümüne bakın';
  END IF;

  IF (SELECT attnotnull FROM pg_attribute
      WHERE attrelid = 'public.profiles'::regclass AND attname = 'phone' AND NOT attisdropped) THEN
    RAISE EXCEPTION '01: profiles.phone NOT NULL; tasarım phone sütununu NULL yapmaya dayanıyor';
  END IF;

  IF to_regprocedure('public.get_callable_phone(uuid)') IS NULL THEN
    RAISE EXCEPTION '01: get_callable_phone(uuid) bulunamadı; imza farklı. 00_on_kontrol F bölümüne bakın';
  END IF;

  IF (SELECT prorettype FROM pg_proc WHERE oid = to_regprocedure('public.get_callable_phone(uuid)')) <> 'text'::regtype THEN
    RAISE EXCEPTION '01: get_callable_phone text dönmüyor; 00_on_kontrol F bölümüne bakın';
  END IF;

  -- phone/push_token kullanan bilinmeyen bir view varsa dur (o view sızıntıyı sürdürebilir)
  SELECT string_agg(DISTINCT v.oid::regclass::text, ', ') INTO v_view
  FROM pg_depend d
  JOIN pg_rewrite r   ON r.oid = d.objid
  JOIN pg_class v     ON v.oid = r.ev_class
  JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
  WHERE d.classid = 'pg_rewrite'::regclass
    AND d.refobjid = 'public.profiles'::regclass
    AND a.attname IN ('phone', 'push_token', 'push_token_platform', 'push_token_updated_at')
    AND v.oid::regclass::text NOT IN ('public_profiles', 'admin_logs_view', 'admin_profiles',
                                      'public.public_profiles', 'public.admin_logs_view', 'public.admin_profiles');
  IF v_view IS NOT NULL THEN
    RAISE EXCEPTION '01: phone/push_token kullanan beklenmeyen view(lar): %. Önce inceleyin.', v_view;
  END IF;

  -- Beyaz listedeki view'lar (public_profiles, admin_logs_view) push_token sütunlarını
  -- kullanıyorsa dur. İki uygulama da public_profiles'ı select('*') ile okuyor:
  --  * security_invoker=true ise: 01'den sonra view "permission denied" verir (uygulama kırılır).
  --  * security_invoker yoksa: view sahibinin yetkisiyle çalışır, push_token sızmaya devam eder.
  -- Çözüm: view'ı push_token sütunları olmadan yeniden tanımlayın, sonra 01'i tekrar çalıştırın.
  SELECT string_agg(DISTINCT v.oid::regclass::text || ' (security_invoker='
                    || coalesce((SELECT option_value FROM pg_options_to_table(v.reloptions)
                                 WHERE option_name = 'security_invoker'), 'yok/false') || ')', ', ')
    INTO v_view
  FROM pg_depend d
  JOIN pg_rewrite r   ON r.oid = d.objid
  JOIN pg_class v     ON v.oid = r.ev_class
  JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
  WHERE d.classid = 'pg_rewrite'::regclass
    AND d.refobjid = 'public.profiles'::regclass
    AND a.attname IN ('push_token', 'push_token_platform', 'push_token_updated_at')
    AND v.oid <> 'public.profiles'::regclass
    AND v.oid IS DISTINCT FROM to_regclass('public.admin_profiles');
  IF v_view IS NOT NULL THEN
    RAISE EXCEPTION '01: push_token sütunlarını kullanan view: %. security_invoker=true ise 01 sonrası "permission denied" verir (public_profiles select(*) kırılır); değilse token sızmaya devam eder. View''ı push_token sütunları olmadan yeniden tanımlayın. 00_on_kontrol Q bölümüne bakın.', v_view;
  END IF;

  -- profiles'ı tüm satır olarak okuyan SECURITY INVOKER fonksiyon/tetikleyici varsa dur.
  -- 3. adımdaki tablo düzeyi REVOKE'tan sonra bunlar çağıranın (authenticated) yetkisiyle
  -- push_token sütunlarını da okumaya çalışır ve "permission denied" alır. Örn.
  -- messages üzerindeki böyle bir tetikleyici mesaj göndermeyi kırar.
  -- (Belirli sütun seçen INVOKER fonksiyonlar etkilenmez; 00_on_kontrol V bölümü geniş listeyi verir.)
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_view
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prokind = 'f'
    AND NOT p.prosecdef
    AND (p.prosrc ~* 'select\s+\*\s+(into\s+(strict\s+)?[a-z_0-9.]+\s+)?from\s+(public\.)?profiles\M'
         OR p.prosrc ~* '\m(public\.)?profiles\s*%\s*rowtype'
         OR p.prosrc ~* 'push_token'
         OR p.prorettype = 'public.profiles'::regtype);
  IF v_view IS NOT NULL THEN
    RAISE EXCEPTION '01: profiles''ı tüm satır olarak (SELECT * / %%ROWTYPE / push_token) okuyan SECURITY INVOKER fonksiyon(lar): %. 01 sonrası "permission denied" alırlar. Sütunları açıkça seçecek şekilde düzeltin ya da SECURITY DEFINER yapın (push_token''a sadece YAZAN fonksiyon sorun değildir; inceleyip konuşun). 00_on_kontrol V bölümüne bakın.', v_view;
  END IF;
END
$$;

-- ---------------------------------------------------------------------
-- 2. Değişmeden önceki halin yedeği (ilk çalıştırmada alınır, sonra korunur)
-- ---------------------------------------------------------------------
INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
SELECT '01', 'tablo_acl', 'public.profiles',
       jsonb_build_object('acl', c.relacl::text, 'sahip', c.relowner)
FROM pg_class c
WHERE c.oid = 'public.profiles'::regclass
ON CONFLICT DO NOTHING;

INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
SELECT '01', 'fonksiyon_tanim', 'public.get_callable_phone(uuid)',
       jsonb_build_object('tanim', pg_get_functiondef(to_regprocedure('public.get_callable_phone(uuid)')))
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------
-- 3. Push token sütunları: giriş yapmış kullanıcılar ve anon artık okuyamaz
--    (UPDATE yetkisi aynen kalır; uygulama token'ı yazmaya devam eder)
-- ---------------------------------------------------------------------
REVOKE SELECT ON public.profiles FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_sutunlar text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_sutunlar
  FROM pg_attribute
  WHERE attrelid = 'public.profiles'::regclass
    AND attnum > 0
    AND NOT attisdropped
    AND attname NOT IN ('push_token', 'push_token_platform', 'push_token_updated_at');

  -- anon da güvenli sütunları alır: girişsiz kullanıcının okuduğu sabit ilanlar
  -- (pinned_listings) profiles'ı join'liyor; RLS zaten anon'a satır göstermiyor,
  -- ama yetki olmazsa join "permission denied" ile tüm sorguyu düşürür.
  EXECUTE format('GRANT SELECT (%s) ON public.profiles TO anon, authenticated', v_sutunlar);
END
$$;

-- ---------------------------------------------------------------------
-- 4. Telefon numarası: profile_private tablosuna taşınır
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profile_private (
  user_id    uuid PRIMARY KEY
             REFERENCES public.profiles (id) ON DELETE CASCADE
             DEFERRABLE INITIALLY DEFERRED,   -- profil INSERT'i sırasında da yazılabilsin
  phone      text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.profile_private IS
  'Kullanıcının gizli alanları (telefon). İstemciye kapalı; sadece SECURITY DEFINER fonksiyonlar ve admin_profiles view''ı okur.';

ALTER TABLE public.profile_private ENABLE ROW LEVEL SECURITY;   -- politika yok = istemci hiçbir satır göremez
REVOKE ALL ON public.profile_private FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.profile_private TO service_role;

-- profiles.phone'a yazılan değeri yakalayan tetikleyici
CREATE OR REPLACE FUNCTION public.profiles_telefonu_ayir()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.phone IS NOT NULL THEN
    IF btrim(NEW.phone::text) = '' THEN
      -- Boş metin: kullanıcı numarasını sildi
      UPDATE public.profile_private
         SET phone = NULL, updated_at = now()
       WHERE user_id = NEW.id;
    ELSE
      INSERT INTO public.profile_private (user_id, phone, updated_at)
      VALUES (NEW.id, NEW.phone::text, now())
      ON CONFLICT (user_id) DO UPDATE
        SET phone = EXCLUDED.phone, updated_at = now();
    END IF;
    NEW.phone := NULL;
  END IF;
  -- NEW.phone NULL ise: değişiklik yok (eski sürümler formda NULL gönderiyor)
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.profiles_telefonu_ayir() FROM PUBLIC, anon, authenticated;

-- "zz_" öneki: diğer BEFORE tetikleyicileri (ör. doğrulama) numarayı görsün, bu en son çalışsın
DROP TRIGGER IF EXISTS zz_profiles_telefonu_ayir ON public.profiles;
CREATE TRIGGER zz_profiles_telefonu_ayir
  BEFORE INSERT OR UPDATE OF phone ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_telefonu_ayir();

-- Mevcut numaraları taşı, sonra profiles.phone'u boşalt
INSERT INTO public.profile_private (user_id, phone)
SELECT p.id, p.phone::text
FROM public.profiles p
WHERE p.phone IS NOT NULL AND btrim(p.phone::text) <> ''
ON CONFLICT (user_id) DO UPDATE SET phone = EXCLUDED.phone, updated_at = now();

UPDATE public.profiles SET phone = NULL WHERE phone IS NOT NULL;   -- tetikleyici NULL'da bir şey yapmaz

-- ---------------------------------------------------------------------
-- 5. Kullanıcının kendi gizli alanları
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_profile_private()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object('phone', nullif(btrim(pp.phone), ''))
  FROM (SELECT auth.uid() AS uid) u
  LEFT JOIN public.profile_private pp ON pp.user_id = u.uid
  WHERE u.uid IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.get_my_profile_private() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_profile_private() TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. Arama için numara: yetki ve hız sınırı kontrollü get_callable_phone
--    (imza ve dönüş tipi aynı; uygulamadaki çağrılar değişmez)
--
--    Hız sınırı: bir kullanıcı 1 saat içinde en fazla 20 FARKLI kişinin numarasını
--    sorgulayabilir (aynı kişiyi tekrar sorgulamak sayılmaz). Uygulamada fonksiyon
--    sadece "ara" düğmesinden çağrılıyor (oda mesajı sahibi, sabit ilan sahibi,
--    DM karşı tarafı); meşru kullanım bu sınıra yaklaşmaz. Sınır aşılınca hata
--    döner; uygulama bunu "arama başlatılamadı" uyarısı olarak gösterir (çökmez).
--    Kendisi ve admin sınıra tabi değildir. Kayıtlar 1 günden eski olunca silinir.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.telefon_sorgu_kaydi (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  arayan    uuid        NOT NULL,
  hedef     uuid        NOT NULL,
  sorgu_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.telefon_sorgu_kaydi IS
  'get_callable_phone hız sınırı için kim kimin numarasını sorguladı (en fazla 1 gün tutulur). İstemciye kapalı.';
CREATE INDEX IF NOT EXISTS telefon_sorgu_kaydi_arayan_idx ON public.telefon_sorgu_kaydi (arayan, sorgu_at);
ALTER TABLE public.telefon_sorgu_kaydi ENABLE ROW LEVEL SECURITY;    -- politika yok = istemci göremez
REVOKE ALL ON public.telefon_sorgu_kaydi FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.telefon_sorgu_kaydi TO service_role;

-- Not: kayıt yazdığı için fonksiyon artık VOLATILE (önceki tanım STABLE olabilir).
CREATE OR REPLACE FUNCTION public.get_callable_phone(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid    uuid := auth.uid();
  v_gizli  boolean;
  v_tel    text;
  v_sayi   integer;
BEGIN
  IF v_uid IS NULL OR p_user_id IS NULL THEN
    RETURN NULL;                                   -- girişsiz kullanıcı numara göremez
  END IF;

  SELECT coalesce(p.hide_phone, true) INTO v_gizli
  FROM public.profiles p
  WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT pp.phone INTO v_tel FROM public.profile_private pp WHERE pp.user_id = p_user_id;
  v_tel := nullif(btrim(v_tel), '');               -- boş metin numara değildir; istemci NULL'u "gizli" gösterir

  IF v_uid = p_user_id OR public.is_admin() THEN
    RETURN v_tel;                                  -- kendisi ve admin her zaman görür, sınır yok
  END IF;

  -- Hız sınırı (gizli numaralı hedefleri sorgulamak da sayılır: numara taraması yavaşlasın)
  DELETE FROM public.telefon_sorgu_kaydi
   WHERE arayan = v_uid AND sorgu_at < now() - interval '1 day';

  IF NOT EXISTS (SELECT 1 FROM public.telefon_sorgu_kaydi
                 WHERE arayan = v_uid AND hedef = p_user_id
                   AND sorgu_at > now() - interval '1 hour') THEN
    SELECT count(DISTINCT hedef) INTO v_sayi
    FROM public.telefon_sorgu_kaydi
    WHERE arayan = v_uid AND sorgu_at > now() - interval '1 hour';
    IF v_sayi >= 20 THEN
      RAISE EXCEPTION 'TELEFON_SORGU_LIMITI: Çok fazla numara sorguladınız, lütfen daha sonra tekrar deneyin.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.telefon_sorgu_kaydi (arayan, hedef) VALUES (v_uid, p_user_id);

  IF v_gizli THEN
    RETURN NULL;                                   -- "numaramı gizle" açık
  END IF;

  IF EXISTS (SELECT 1 FROM public.blocked_users b
             WHERE (b.blocker_id = p_user_id AND b.blocked_id = v_uid)
                OR (b.blocker_id = v_uid AND b.blocked_id = p_user_id)) THEN
    RETURN NULL;                                   -- iki yönden biri engellemişse
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles me WHERE me.id = v_uid AND coalesce(me.is_banned, false)) THEN
    RETURN NULL;                                   -- banlı kullanıcı numara alamaz
  END IF;

  RETURN v_tel;
END
$$;

-- ---------------------------------------------------------------------
-- 7. Admin paneli için telefonlu profil görünümü
--    View sahibinin yetkisiyle çalışır (profile_private'ı okuyabilsin diye);
--    WHERE is_admin() admin olmayan herkese boş sonuç döndürür.
--    security_barrier: kullanıcı filtreleri is_admin() kontrolünden önce çalışamaz.
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW public.admin_profiles
WITH (security_barrier = true)
AS
SELECT p.id,
       p.first_name,
       p.last_name,
       pp.phone,
       p.city_id,
       p.avatar_url,
       p.hide_phone,
       p.is_banned,
       p.banned_at,
       p.banned_reason,
       p.role,
       p.created_at,
       p.last_seen_at
FROM public.profiles p
LEFT JOIN public.profile_private pp ON pp.user_id = p.id
WHERE (SELECT public.is_admin());

REVOKE ALL ON public.admin_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_profiles TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8. SECURITY DEFINER fonksiyonlarda search_path sabitleme
--    Sadece bu oturumun sahibi olduğu ve search_path'i olmayan fonksiyonlar.
--    Değer, Supabase'in varsayılanıyla aynı şemaları içerir (public, extensions).
-- ---------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS imza
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) c WHERE c LIKE 'search_path=%')
  LOOP
    INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
    VALUES ('01', 'search_path', r.imza::text, NULL)
    ON CONFLICT DO NOTHING;
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions, pg_temp', r.imza);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------
-- 9. anon'un gereksiz EXECUTE yetkileri
--    Dokunulmayanlar: is_admin (role=public politikalarda kullanılıyor; anon
--    sorgularında da çalışmak zorunda), herhangi bir politikada ya da view'da
--    geçen fonksiyonlar, tetikleyici fonksiyonları, sahibi farklı olanlar.
--    Uygulama girişten önce hiçbir RPC çağırmıyor (kodda kontrol edildi).
--    Auth hook'ları (adında "hook" geçen ya da (event jsonb) RETURNS jsonb imzalı
--    fonksiyonlar) hiç ellenmez: supabase_auth_admin onları PUBLIC üzerinden
--    çalıştırıyor olabilir, yetki kalkarsa bütün girişler kırılır.
--    PUBLIC'ten alınan yetki, anon dışındaki Supabase sistem rollerine (varsa)
--    açıkça geri verilir; böylece sadece anon yetkisini kaybeder.
-- ---------------------------------------------------------------------
DO $$
DECLARE
  r        record;
  v_roller text;
BEGIN
  SELECT string_agg(quote_ident(rolname), ', ') INTO v_roller
  FROM pg_roles
  WHERE rolname IN ('authenticated', 'service_role', 'supabase_auth_admin', 'supabase_storage_admin',
                    'supabase_realtime_admin', 'authenticator');

  FOR r IN
    SELECT p.oid::regprocedure AS imza, p.proacl, p.proowner
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND p.prorettype <> 'trigger'::regtype
      AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
      AND p.proname <> 'is_admin'
      AND p.proname NOT ILIKE '%hook%'
      AND NOT (p.prorettype = 'jsonb'::regtype AND p.proargtypes::oid[] = ARRAY['jsonb'::regtype::oid])
      AND NOT EXISTS (
        SELECT 1 FROM pg_policies pp
        WHERE (coalesce(pp.qual, '') || ' ' || coalesce(pp.with_check, '')) ~ ('\m' || p.proname || '\('))
      AND NOT EXISTS (
        SELECT 1 FROM pg_views v
        WHERE v.schemaname = 'public' AND v.definition ~ ('\m' || p.proname || '\('))
  LOOP
    INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
    VALUES ('01', 'fonksiyon_acl', r.imza::text, jsonb_build_object('acl', r.proacl::text, 'sahip', r.proowner))
    ON CONFLICT DO NOTHING;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', r.imza);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.imza, v_roller);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------
-- 9b. Push gönderen / token okuyan / profiles satırı döndüren yardımcılar
--     Bunları istemci çağırmıyor; tetikleyiciler SECURITY DEFINER olduğu için
--     sahibinin (postgres) yetkisiyle çağırır, grant'ten etkilenmez. Giriş yapmış
--     kullanıcı bunları doğrudan çağırıp herkese bildirim atamasın / token okumasın.
--     Hariç: uygulamanın ve admin panelinin çağırdığı RPC'ler (kodda tarandı),
--     auth hook'ları, politika/view içinde geçenler, SECURITY INVOKER bir
--     fonksiyondan çağrılanlar (o zaman çağıranın yetkisi gerekir).
-- ---------------------------------------------------------------------
DO $$
DECLARE
  r record;
  v_istemci_rpc constant text[] := ARRAY[
    -- mobil
    'get_or_create_conversation', 'clear_conversation', 'delete_direct_message', 'mark_conversation_as_read',
    'delete_conversation', 'touch_last_seen', 'get_callable_phone', 'delete_room_message', 'reserve_pin',
    'submit_ban_appeal', 'delete_user_account', 'sync_revenuecat_subscription', 'request_payment',
    'filter_banned_words', 'get_my_profile_private',
    -- admin
    'approve_payment_request', 'reject_payment_request', 'admin_get_logs',
    -- politikalarda kullanılanlar
    'is_admin', 'is_blocked'];
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure AS imza, p.proname, p.proacl, p.proowner
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND p.prorettype <> 'trigger'::regtype
      AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND p.proname <> ALL (v_istemci_rpc)
      AND p.proname NOT ILIKE '%hook%'
      AND NOT (p.prorettype = 'jsonb'::regtype AND p.proargtypes::oid[] = ARRAY['jsonb'::regtype::oid])
      AND (p.prosrc ILIKE '%push_token%'
           OR p.prosrc ILIKE '%net.http%'
           OR p.prosrc ILIKE '%http_post%'
           OR p.prosrc ILIKE '%exp.host%'
           OR p.prosrc ILIKE '%send_expo_push%'
           OR p.prosrc ILIKE '%send_push_notification%'
           OR p.proname ILIKE '%push%'
           OR p.prorettype = 'public.profiles'::regtype
           OR p.prosrc ~* 'to_jsonb\(\s*p\s*\)|row_to_json\(\s*p\s*\)|select\s+\*\s+from\s+(public\.)?profiles')
      AND (has_function_privilege('authenticated', p.oid, 'EXECUTE')
           OR has_function_privilege('anon', p.oid, 'EXECUTE'))
      AND NOT EXISTS (
        SELECT 1 FROM pg_policies pp
        WHERE (coalesce(pp.qual, '') || ' ' || coalesce(pp.with_check, '')) ~ ('\m' || p.proname || '\('))
      AND NOT EXISTS (
        SELECT 1 FROM pg_views v
        WHERE v.schemaname = 'public' AND v.definition ~ ('\m' || p.proname || '\('))
  LOOP
    IF EXISTS (SELECT 1 FROM pg_proc q JOIN pg_namespace qn ON qn.oid = q.pronamespace
               WHERE qn.nspname = 'public' AND NOT q.prosecdef AND q.oid <> r.oid
                 AND q.prosrc ~ ('\m' || r.proname || '\(')) THEN
      RAISE NOTICE '9b: % atlandı (SECURITY INVOKER bir fonksiyondan çağrılıyor)', r.imza;
      CONTINUE;
    END IF;
    INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
    VALUES ('01', 'fonksiyon_acl', r.imza::text, jsonb_build_object('acl', r.proacl::text, 'sahip', r.proowner))
    ON CONFLICT DO NOTHING;   -- 9. adım yedeklediyse orijinal kayıt korunur
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.imza);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.imza);
    RAISE NOTICE '9b: % artık sadece service_role tarafından çağrılabilir', r.imza;
  END LOOP;
END
$$;

-- cleanup_duplicate_subscriptions: uygulama ve admin paneli çağırmıyor, kontrolsüz
-- DELETE yapıyor -> sadece service_role (cron/sunucu) çalıştırabilsin.
DO $$
DECLARE
  v_oid oid := to_regprocedure('public.cleanup_duplicate_subscriptions()');
BEGIN
  IF v_oid IS NOT NULL THEN
    INSERT INTO censal_yedek.kayit (adim, tur, nesne, veri)
    SELECT '01', 'fonksiyon_acl', v_oid::regprocedure::text, jsonb_build_object('acl', p.proacl::text, 'sahip', p.proowner)
    FROM pg_proc p WHERE p.oid = v_oid
    ON CONFLICT DO NOTHING;   -- 9. adım daha önce yedeklediyse orijinal kayıt korunur
    REVOKE EXECUTE ON FUNCTION public.cleanup_duplicate_subscriptions() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.cleanup_duplicate_subscriptions() TO service_role;
  END IF;
END
$$;

-- ---------------------------------------------------------------------
-- 10. Son doğrulama (beklenen sonuç değilse tüm transaction geri alınır)
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF has_column_privilege('authenticated', 'public.profiles', 'push_token', 'SELECT') THEN
    RAISE EXCEPTION '01 doğrulama: authenticated hâlâ push_token okuyabiliyor';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.profiles', 'first_name', 'SELECT') THEN
    RAISE EXCEPTION '01 doğrulama: authenticated first_name okuyamıyor (uygulama kırılır)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE phone IS NOT NULL) THEN
    RAISE EXCEPTION '01 doğrulama: profiles.phone hâlâ dolu satır var';
  END IF;
  IF has_table_privilege('authenticated', 'public.profile_private', 'SELECT') THEN
    RAISE EXCEPTION '01 doğrulama: authenticated profile_private okuyabiliyor';
  END IF;
  IF has_table_privilege('authenticated', 'public.telefon_sorgu_kaydi', 'SELECT') THEN
    RAISE EXCEPTION '01 doğrulama: authenticated telefon_sorgu_kaydi okuyabiliyor';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.get_callable_phone(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '01 doğrulama: authenticated get_callable_phone çalıştıramıyor (arama kırılır)';
  END IF;
  IF NOT has_function_privilege('anon', 'public.is_admin()', 'EXECUTE') THEN
    RAISE EXCEPTION '01 doğrulama: anon is_admin() çalıştıramıyor (girişsiz ekranlar kırılır)';
  END IF;
END
$$;

COMMIT;
