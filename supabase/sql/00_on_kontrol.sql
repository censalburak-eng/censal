-- =====================================================================
-- 00_on_kontrol.sql  —  SADECE OKUMA (SELECT). Hiçbir şeyi değiştirmez.
-- =====================================================================
-- Amaç: 01 ve 02'yi uygulamadan önce, dosyaların dayandığı varsayımları
-- canlı veritabanında doğrulamak.
--
-- Supabase SQL editörü çoklu sorguda yalnızca SON sonucu gösterdiği için
-- her şey tek bir sorguda toplanmıştır. Sonuç tablosunun sütunları:
--   bolum     : kontrol grubu (A, B, C ...)
--   nesne     : kontrol edilen tablo/sütun/fonksiyon/politika
--   deger     : canlıdaki gerçek durum
--   beklenen  : 01/02'nin varsaydığı durum (boşsa sadece bilgi amaçlı)
--
-- NE ZAMAN DURMALI (01/02'yi uygulamadan önce konuşun):
--   * A1: PostgreSQL 15'ten eski.
--   * B : profiles.id uuid değil ya da phone "null=NO".
--   * C : profiles SELECT politikası "true" değil (yapı değişmiş olabilir).
--   * F : get_callable_phone imzası "get_callable_phone(p_user_id uuid)" değil
--         ya da dönüşü text değil. Fonksiyon sahibi current_user değil.
--   * G : delete_room_message / delete_direct_message "is_deleted" alanını
--         true yapmıyor da satırı DELETE ediyorsa (02 tasarımı UPDATE'e göre).
--         protect_profile_fields / messages_guard, phone ya da body
--         değişikliğinde hata fırlatıyorsa.
--   * I : profiles.phone ya da push_token kullanan, public_profiles ve
--         admin_logs_view dışında bir view varsa (01 bu durumda kendini durdurur).
--   * J : "mesaj okuma" ve "dm oku" SELECT politikalarının USING ifadesi
--         "((NOT is_deleted) AND " ile başlamıyorsa (02 bu durumda kendini durdurur).
--   * L : messages/direct_messages.body için "boş metin olamaz" türünde bir
--         CHECK varsa (02 silinen mesajın body'sini '' yapar).
--   * O : censal_yedek / profile_private / silinen_mesaj_arsivi zaten varsa
--         daha önce bir uygulama yapılmış demektir; README'deki sırayı kontrol edin.
-- =====================================================================

WITH fn AS (
  SELECT p.oid,
         p.proname,
         p.oid::regprocedure::text           AS imza,
         p.prosecdef,
         pg_get_userbyid(p.proowner)         AS sahip,
         p.proconfig,
         p.prorettype::regtype::text         AS donus,
         p.prosrc
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prokind = 'f'
)
SELECT bolum, nesne, deger, beklenen FROM (

  -- A. Sunucu ve oturum ------------------------------------------------
  SELECT 'A1 sunucu' AS bolum, 'version' AS nesne, version() AS deger,
         'PostgreSQL 15 veya üstü' AS beklenen
  UNION ALL
  SELECT 'A2 oturum', 'current_user', current_user::text,
         'postgres (F bölümündeki fonksiyon sahipleriyle aynı olmalı)'

  -- B. profiles sütunları ve sütun bazlı SELECT yetkisi ------------------
  UNION ALL
  SELECT 'B profiles sutun', c.column_name,
         c.data_type || ' | null=' || c.is_nullable
           || ' | anon_select=' || has_column_privilege('anon', 'public.profiles', c.column_name, 'SELECT')
           || ' | auth_select=' || has_column_privilege('authenticated', 'public.profiles', c.column_name, 'SELECT'),
         CASE c.column_name
           WHEN 'id'                    THEN 'uuid'
           WHEN 'phone'                 THEN 'null=YES (01 bu sütunu NULL yapar)'
           WHEN 'push_token'            THEN 'şu an auth_select=true; 01 sonrası false olmalı'
           WHEN 'push_token_platform'   THEN 'şu an auth_select=true; 01 sonrası false olmalı'
           WHEN 'push_token_updated_at' THEN 'şu an auth_select=true; 01 sonrası false olmalı'
           ELSE ''
         END
  FROM information_schema.columns c
  WHERE c.table_schema = 'public' AND c.table_name = 'profiles'

  -- C. profiles politikaları ----------------------------------------------
  UNION ALL
  SELECT 'C profiles politika', policyname,
         cmd || ' | roles=' || roles::text || ' | USING: ' || coalesce(qual, '-') || ' | CHECK: ' || coalesce(with_check, '-'),
         CASE WHEN cmd = 'SELECT' THEN 'profiles_select_authenticated: USING true (01 bunu değiştirmez)' ELSE '' END
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'profiles'

  -- D. Tablo/view yetkileri (ACL) -----------------------------------------
  UNION ALL
  SELECT 'D tablo yetki', c.oid::regclass::text,
         coalesce(c.relacl::text, '(varsayılan)') || ' | relkind=' || c.relkind
           || ' | secenek=' || coalesce(array_to_string(c.reloptions, ','), '-'),
         CASE WHEN c.relname = 'profiles' THEN 'anon=...r... ve authenticated=...r... (tablo düzeyinde SELECT) olmalı; PUBLIC SELECT olmamalı' ELSE '' END
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname IN ('profiles', 'messages', 'direct_messages', 'admin_logs_view', 'public_profiles', 'blocked_users')

  -- E. Tetikleyiciler -------------------------------------------------------
  UNION ALL
  SELECT 'E tetikleyici', t.tgrelid::regclass::text || '.' || t.tgname,
         pg_get_triggerdef(t.oid, true),
         'BEFORE INSERT/UPDATE tetikleyicileri alfabetik sırayla çalışır; 01/02 kendi tetikleyicilerini "zz_" ile sona koyar'
  FROM pg_trigger t
  WHERE NOT t.tgisinternal
    AND t.tgrelid IN ('public.profiles'::regclass, 'public.messages'::regclass, 'public.direct_messages'::regclass)

  -- F. public şemasındaki fonksiyonlar -----------------------------------
  UNION ALL
  SELECT 'F fonksiyon', f.imza,
         'secdef=' || f.prosecdef
           || ' | sahip=' || f.sahip
           || ' | donus=' || f.donus
           || ' | config=' || coalesce(array_to_string(f.proconfig, ';'), '-')
           || ' | anon=' || has_function_privilege('anon', f.oid, 'EXECUTE')
           || ' | auth=' || has_function_privilege('authenticated', f.oid, 'EXECUTE')
           || ' | politikada=' || EXISTS (
                SELECT 1 FROM pg_policies pp
                WHERE pp.schemaname = 'public'
                  AND (coalesce(pp.qual, '') || ' ' || coalesce(pp.with_check, '')) ~ ('\m' || f.proname || '\('))
           || ' | viewde=' || EXISTS (
                SELECT 1 FROM pg_views v
                WHERE v.schemaname = 'public' AND v.definition ~ ('\m' || f.proname || '\(')),
         CASE f.proname
           WHEN 'get_callable_phone' THEN 'imza get_callable_phone(p_user_id uuid), donus=text'
           WHEN 'is_admin'           THEN 'anon=true KALMALI (role=public politikalarda kullanılıyor); 01 dokunmaz'
           WHEN 'cleanup_duplicate_subscriptions' THEN 'uygulama çağırmıyor; 01 anon ve authenticated EXECUTE yetkisini kaldırır'
           ELSE CASE WHEN f.prosecdef AND f.sahip <> current_user::text
                     THEN 'DİKKAT: sahibi current_user değil, 01 bu fonksiyonu atlar' ELSE '' END
         END
  FROM fn f

  -- G. 01/02'nin davranışını etkileyen fonksiyonların tam tanımı ----------
  UNION ALL
  SELECT 'G tanim', f.imza, pg_get_functiondef(f.oid),
         CASE f.proname
           WHEN 'get_callable_phone'    THEN 'Telefonu profiles.phone''dan okuyor olmalı; gizleme/engelleme kontrolü var mı? (01 yeniden yazar)'
           WHEN 'delete_room_message'   THEN 'is_deleted = true UPDATE yapmalı (DELETE değil)'
           WHEN 'delete_direct_message' THEN 'is_deleted = true UPDATE yapmalı (DELETE değil)'
           WHEN 'is_admin'              THEN 'auth.uid() ile admins tablosuna bakmalı'
           WHEN 'protect_profile_fields' THEN 'phone değişikliğinde hata fırlatmamalı; auth.uid() NULL iken (SQL editörü) toplu UPDATE''i engellememeli'
           WHEN 'messages_guard'        THEN 'UPDATE''te body/media_key temizlenmesini engellememeli'
           WHEN 'dm_guard'              THEN 'UPDATE''te body/media_key temizlenmesini engellememeli'
           WHEN 'submit_ban_appeal'     THEN 'profiles.phone okuyorsa 01 sonrası NULL alır (bilgi)'
           ELSE ''
         END
  FROM fn f
  WHERE f.proname IN ('get_callable_phone', 'delete_room_message', 'delete_direct_message', 'is_admin',
                      'protect_profile_fields', 'messages_guard', 'dm_guard', 'submit_ban_appeal')

  -- H. Kaynağında phone / push_token geçen fonksiyonlar -------------------
  UNION ALL
  SELECT 'H phone/push_token geçen', f.imza,
         'secdef=' || f.prosecdef || ' | phone=' || (f.prosrc ILIKE '%phone%') || ' | push_token=' || (f.prosrc ILIKE '%push_token%'),
         'push_token okuyan push fonksiyonları secdef=true olmalı (sütun yetkisinden etkilenmez). '
           || 'profiles.phone okuyan fonksiyon (get_callable_phone hariç) 01 sonrası NULL görür.'
  FROM fn f
  WHERE f.prosrc ILIKE '%phone%' OR f.prosrc ILIKE '%push_token%'

  -- I. profiles sütunlarına bağımlı view'lar --------------------------------
  UNION ALL
  SELECT 'I view->profiles', v.oid::regclass::text,
         'kullandigi_sutunlar=' || string_agg(DISTINCT a.attname, ',')
           || ' | secenek=' || coalesce(array_to_string(v.reloptions, ','), '-')
           || ' | tanim=' || pg_get_viewdef(v.oid, true),
         'phone/push_token kullanan view yalnızca public_profiles ve admin_logs_view olmalı'
  FROM pg_depend d
  JOIN pg_rewrite r   ON r.oid = d.objid
  JOIN pg_class v     ON v.oid = r.ev_class
  JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
  WHERE d.classid = 'pg_rewrite'::regclass
    AND d.refobjid = 'public.profiles'::regclass
    AND v.oid <> 'public.profiles'::regclass
  GROUP BY v.oid, v.reloptions

  UNION ALL
  SELECT 'I2 admin_logs_view', 'is_admin filtresi var mı',
         CASE WHEN to_regclass('public.admin_logs_view') IS NULL THEN 'view yok'
              ELSE (pg_get_viewdef(to_regclass('public.admin_logs_view'), true) ILIKE '%is_admin%')::text END,
         'false ise: view auth.users e-postalarını giriş yapmış herkese açıyor olabilir -> 03_admin_logs_view.sql uygulanmalı'

  -- J. messages / direct_messages politikaları ---------------------------
  UNION ALL
  SELECT 'J mesaj politika', tablename || '.' || policyname,
         cmd || ' | roles=' || roles::text || ' | USING: ' || coalesce(qual, '-') || ' | CHECK: ' || coalesce(with_check, '-'),
         CASE WHEN cmd = 'SELECT' AND policyname IN ('mesaj okuma', 'dm oku')
              THEN 'USING tam olarak "((NOT is_deleted) AND " ile başlamalı (02 bu öneki kaldırır)' ELSE '' END
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename IN ('messages', 'direct_messages')

  -- K. messages / direct_messages sütunları --------------------------------
  UNION ALL
  SELECT 'K mesaj sutun', c.table_name || '.' || c.column_name,
         c.data_type || ' | null=' || c.is_nullable || ' | default=' || coalesce(c.column_default, '-'),
         CASE WHEN c.column_name IN ('media_key', 'caption', 'lat', 'lng', 'duration_sec') THEN 'null=YES olmalı (02 silinen mesajda NULL yapar)'
              WHEN c.column_name = 'body' THEN 'null=NO ise sorun yok (02 boş metin yazar)'
              WHEN c.column_name = 'id' THEN 'bilgi: arşivde metin olarak tutulur'
              ELSE '' END
  FROM information_schema.columns c
  WHERE c.table_schema = 'public' AND c.table_name IN ('messages', 'direct_messages')

  -- L. Kısıtlar -------------------------------------------------------------
  UNION ALL
  SELECT 'L kisit', con.conrelid::regclass::text || '.' || con.conname,
         con.contype || ' | ' || pg_get_constraintdef(con.oid),
         CASE WHEN con.contype = 'c' THEN 'body/media_key/lat/lng/caption/duration_sec/phone üzerinde boşluk/NULL yasaklayan CHECK var mı?' ELSE '' END
  FROM pg_constraint con
  WHERE con.conrelid IN ('public.profiles'::regclass, 'public.messages'::regclass, 'public.direct_messages'::regclass)

  -- M. Realtime yayını --------------------------------------------------
  UNION ALL
  SELECT 'M realtime', pt.schemaname || '.' || pt.tablename,
         'replica_identity=' || c.relreplident,
         'messages ve direct_messages yayında olmalı (f = FULL)'
  FROM pg_publication_tables pt
  JOIN pg_namespace n ON n.nspname = pt.schemaname
  JOIN pg_class c     ON c.relnamespace = n.oid AND c.relname = pt.tablename
  WHERE pt.pubname = 'supabase_realtime'

  -- N. Sayımlar (işin büyüklüğü) -----------------------------------------
  UNION ALL
  SELECT 'N sayim', 'profiles telefonu dolu',
         (SELECT count(*) FROM public.profiles WHERE phone IS NOT NULL AND btrim(phone::text) <> '')::text,
         '01 bunları profile_private tablosuna taşır, profiles.phone NULL olur'
  UNION ALL
  SELECT 'N sayim', 'messages silinmiş',
         (SELECT count(*) FROM public.messages WHERE is_deleted)::text,
         '02 bunları arşivleyip içeriğini temizler (her satır için bir realtime UPDATE olayı üretir)'
  UNION ALL
  SELECT 'N sayim', 'direct_messages silinmiş',
         (SELECT count(*) FROM public.direct_messages WHERE is_deleted)::text,
         '02 bunları arşivleyip içeriğini temizler'

  -- O. Daha önce uygulama yapılmış mı? ----------------------------------
  UNION ALL
  SELECT 'O onceki calisma', 'schema censal_yedek',
         (to_regnamespace('censal_yedek') IS NOT NULL)::text, 'ilk uygulamadan önce false'
  UNION ALL
  SELECT 'O onceki calisma', 'public.profile_private',
         (to_regclass('public.profile_private') IS NOT NULL)::text, 'ilk uygulamadan önce false'
  UNION ALL
  SELECT 'O onceki calisma', 'public.admin_profiles',
         (to_regclass('public.admin_profiles') IS NOT NULL)::text, 'ilk uygulamadan önce false'
  UNION ALL
  SELECT 'O onceki calisma', 'public.silinen_mesaj_arsivi',
         (to_regclass('public.silinen_mesaj_arsivi') IS NOT NULL)::text, 'ilk uygulamadan önce false'
  UNION ALL
  SELECT 'O onceki calisma', 'public.get_my_profile_private()',
         (to_regprocedure('public.get_my_profile_private()') IS NOT NULL)::text, 'ilk uygulamadan önce false'

) x
ORDER BY bolum, nesne;
