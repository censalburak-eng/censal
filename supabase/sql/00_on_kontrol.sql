-- =====================================================================
-- 00_on_kontrol.sql  —  SADECE OKUMA (SELECT). Hiçbir şeyi değiştirmez.
-- =====================================================================
-- Amaç: 01, 02a ve 02b'yi uygulamadan önce, dosyaların dayandığı varsayımları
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
--   * C : profiles INSERT/UPDATE politikası auth.uid() = id şartı taşımıyorsa
--         (başkasının profilini yazmak mümkün demektir; 01 bunu düzeltmez).
--   * G : is_admin profiles.role (kullanıcının kendi yazabildiği bir sütun) ile
--         karar veriyorsa. is_blocked "auth.uid()" kontrolü yapmıyorsa bilgi.
--   * P : hook fonksiyonu (adında "hook" geçen ya da jsonb -> jsonb) varsa
--         supabase_auth_admin EXECUTE "true" olmalı. 01 adım 9 bunlara dokunmaz.
--   * M/P2: messages/direct_messages REPLICA IDENTITY "i" (USING INDEX) ise
--         02a ve 02_geri_al'ı konuşun (dosyalar d/f/n bekliyor). Birincil anahtar
--         yoksa 02a kendini durdurur.
--   * J : direct_messages UPDATE politikası alıcıya izin veriyor ve WITH CHECK
--         yoksa bilgi: 02a alıcı korumasını ekler. messages UPDATE politikası
--         auth.uid() = user_id dışında birine izin veriyorsa konuşun.
--   * U : push gönderen / token okuyan bir fonksiyonu istemci çağırıyorsa
--         (beklenen kolonunda "İSTEMCİ" yazmayan ama mobil/admin kodunda geçen)
--         01 adım 9b'deki listeye eklenmeli, yoksa o özellik "permission denied" alır.
--   * S : bir storage bucket'ı public=true ise bilgi (dosya adı bilen herkes indirir).
--   * Q : public_profiles push_token sütunlarını kullanıyorsa (iki uygulama da
--         select('*') ile okuyor) 01 kendini durdurur: view'ı bu sütunlar olmadan
--         yeniden tanımlamak gerekir.
--   * V : profiles'ı SELECT * / %ROWTYPE ile okuyan ya da push_token okuyan
--         SECURITY INVOKER fonksiyon/tetikleyici varsa 01 kendini durdurur.
--         tum_satir_json=true satırlarını elle inceleyin (01 bunları yakalamaz).
--   * W : profiles.phone üzerinde UNIQUE index varsa yeni uygulama 01'den önce
--         yayınlanmamalı.
--   * X : "DİKKAT: INVOKER ve is_deleted filtresi yok" satırı varsa 02b'den sonra
--         o fonksiyon silinmiş mesajları da sayar; konuşun.
-- =====================================================================

WITH fn AS (
  SELECT p.oid,
         p.proname,
         p.oid::regprocedure::text           AS imza,
         p.prosecdef,
         pg_get_userbyid(p.proowner)         AS sahip,
         p.proconfig,
         p.prorettype::regtype::text         AS donus,
         p.prorettype                        AS donus_oid,
         p.proargtypes::oid[]                AS argtip,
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
         CASE cmd
           WHEN 'SELECT' THEN 'profiles_select_authenticated: USING true (01 bunu değiştirmez)'
           WHEN 'INSERT' THEN 'CHECK auth.uid() = id olmalı (başkası adına profil açılamamalı)'
           WHEN 'UPDATE' THEN 'USING ve CHECK auth.uid() = id (ya da is_admin()) olmalı; role/is_banned/premium alanları protect_profile_fields ile korunmalı'
           WHEN 'DELETE' THEN 'olmamalı ya da sadece admin'
           ELSE ''
         END
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'profiles'

  -- D. Tablo/view yetkileri (ACL) -----------------------------------------
  UNION ALL
  SELECT 'D tablo yetki', c.oid::regclass::text,
         coalesce(c.relacl::text, '(varsayılan)') || ' | relkind=' || c.relkind::text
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
           WHEN 'is_admin'              THEN 'auth.uid() ile admins tablosuna bakmalı; profiles.role (kullanıcının yazabildiği sütun) kullanmamalı'
           WHEN 'is_blocked'            THEN 'bilgi: iki kullanıcı arasında engel var mı? Başkalarının engel ilişkisini sorgulatıyorsa (auth.uid() kontrolü yoksa) not alın'
           WHEN 'mark_conversation_as_read' THEN 'secdef=true olmalı (02a alıcı koruması secdef RPC''leri etkilemez); sadece read_at yazmalı'
           WHEN 'clear_conversation'    THEN 'secdef=true olmalı; katılımcı kontrolü yapmalı'
           WHEN 'delete_conversation'   THEN 'secdef=true olmalı; katılımcı kontrolü yapmalı'
           WHEN 'protect_profile_fields' THEN 'phone değişikliğinde hata fırlatmamalı; auth.uid() NULL iken (SQL editörü) toplu UPDATE''i engellememeli'
           WHEN 'messages_guard'        THEN 'UPDATE''te body/media_key temizlenmesini engellememeli'
           WHEN 'dm_guard'              THEN 'UPDATE''te body/media_key temizlenmesini engellememeli'
           WHEN 'submit_ban_appeal'     THEN 'profiles.phone okuyorsa 01 sonrası NULL alır (bilgi)'
           ELSE ''
         END
  FROM fn f
  WHERE f.proname IN ('get_callable_phone', 'delete_room_message', 'delete_direct_message', 'is_admin',
                      'protect_profile_fields', 'messages_guard', 'dm_guard', 'submit_ban_appeal',
                      'is_blocked', 'mark_conversation_as_read', 'clear_conversation', 'delete_conversation')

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
              THEN 'USING tam olarak "((NOT is_deleted) AND " ile başlamalı (02b bu öneki kaldırır)'
              WHEN cmd IN ('UPDATE', 'ALL') AND tablename = 'direct_messages'
              THEN 'alıcıya izin veren UPDATE politikası WITH CHECK''siz ise 02a alıcı koruması gerekli (read_at dışı değişiklik engellenir)'
              WHEN cmd IN ('UPDATE', 'ALL') AND tablename = 'messages'
              THEN 'USING ve CHECK auth.uid() = user_id (ya da is_admin()) olmalı'
              ELSE '' END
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
         con.contype::text || ' | ' || pg_get_constraintdef(con.oid),
         CASE WHEN con.contype = 'c' THEN 'body/media_key/lat/lng/caption/duration_sec/phone üzerinde boşluk/NULL yasaklayan CHECK var mı?' ELSE '' END
  FROM pg_constraint con
  WHERE con.conrelid IN ('public.profiles'::regclass, 'public.messages'::regclass, 'public.direct_messages'::regclass)

  -- M. Realtime yayını --------------------------------------------------
  UNION ALL
  SELECT 'M realtime', pt.schemaname || '.' || pt.tablename,
         'replica_identity=' || c.relreplident::text,
         'messages ve direct_messages yayında olmalı. 02a öncesi f (FULL) beklenir, 02a sonrası d (DEFAULT)'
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

  -- P. Auth hook fonksiyonları (01 adım 9 bunları hariç tutar) ------------
  UNION ALL
  SELECT 'P hook', f.imza,
         'secdef=' || f.prosecdef || ' | sahip=' || f.sahip
           || ' | auth_admin=' || CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin')
                                       THEN has_function_privilege('supabase_auth_admin', f.oid, 'EXECUTE')::text ELSE 'rol yok' END
           || ' | anon=' || has_function_privilege('anon', f.oid, 'EXECUTE')
           || ' | auth=' || has_function_privilege('authenticated', f.oid, 'EXECUTE'),
         'auth_admin=true olmalı (hook giriş sırasında supabase_auth_admin ile çalışır); 01 dokunmaz'
  FROM fn f
  WHERE f.proname ILIKE '%hook%'
     OR (f.donus_oid = 'jsonb'::regtype AND f.argtip = ARRAY['jsonb'::regtype::oid])

  -- P2. REPLICA IDENTITY ve birincil anahtar (yayında olmasa da) ----------
  UNION ALL
  SELECT 'P2 replica identity', c.oid::regclass::text,
         'relreplident=' || c.relreplident::text
           || ' | birincil_anahtar=' || EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'p'),
         '02a öncesi f, sonrası d. birincil_anahtar=true olmalı (yoksa 02a durur)'
  FROM pg_class c
  WHERE c.oid IN ('public.messages'::regclass, 'public.direct_messages'::regclass)

  -- Q. View tanımları -------------------------------------------------------
  UNION ALL
  SELECT 'Q view tanim', c.oid::regclass::text,
         'secenek=' || coalesce(array_to_string(c.reloptions, ','), '-')
           || ' | acl=' || coalesce(c.relacl::text, '(varsayılan)')
           || ' | tanim=' || pg_get_viewdef(c.oid, true),
         CASE c.relname
           WHEN 'public_profiles' THEN 'push_token SEÇMEMELİ (seçiyorsa 01 durur). security_invoker=true ise çağıranın yetkisiyle çalışır, false/yok ise sahibinin (sütun yetkisini aşar)'
           WHEN 'admin_logs_view' THEN 'is_admin() filtresi olmalı; yoksa 03_admin_logs_view.sql'
           WHEN 'admin_profiles'  THEN '01 oluşturur; is_admin() filtresi olmalı'
           ELSE '' END
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
    AND c.relname IN ('public_profiles', 'admin_logs_view', 'admin_profiles')

  -- R. ban_appeals / admin_logs politikaları -------------------------------
  UNION ALL
  SELECT 'R politika', tablename || '.' || policyname,
         cmd || ' | roles=' || roles::text || ' | USING: ' || coalesce(qual, '-') || ' | CHECK: ' || coalesce(with_check, '-'),
         CASE WHEN cmd IN ('SELECT', 'ALL')
              THEN 'SELECT sadece admin (is_admin()) ya da kayıt sahibi (auth.uid() = user_id) olmalı; true ise herkes okur'
              ELSE '' END
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename IN ('ban_appeals', 'admin_logs')

  UNION ALL
  SELECT 'R sayim', 'ban_appeals.user_phone dolu',
         CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.columns
                               WHERE table_schema = 'public' AND table_name = 'ban_appeals' AND column_name = 'user_phone')
              THEN 'sütun yok'
              ELSE (xpath('/row/x/text()', query_to_xml(
                     'SELECT count(*) AS x FROM public.ban_appeals WHERE coalesce(btrim(user_phone::text), '''') <> ''''',
                     false, true, '')))[1]::text END,
         'bilgi: telefon burada da kopya olarak duruyor; R politikası herkese açıksa sızıntı devam eder (temizlik önerisi README''de)'

  -- S. Storage bucket'ları -------------------------------------------------
  UNION ALL
  SELECT 'S storage', 'buckets (id=public)',
         CASE WHEN to_regclass('storage.buckets') IS NULL THEN 'storage.buckets yok'
              ELSE coalesce((xpath('/row/x/text()', query_to_xml(
                     'SELECT string_agg(id || ''='' || public::text, '', '' ORDER BY id) AS x FROM storage.buckets',
                     false, true, '')))[1]::text, '(bucket yok)') END,
         'bilgi: public=true bucket''taki dosyalar URL''yi bilen herkese açık (mesaj medyası için private önerilir)'

  -- T. hide_phone dağılımı -------------------------------------------------
  UNION ALL
  SELECT 'T hide_phone', 'true / false / null',
         CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.columns
                               WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'hide_phone')
              THEN 'sütun yok (01 get_callable_phone hide_phone kullanıyor: DUR)'
              ELSE (xpath('/row/x/text()', query_to_xml(
                     'SELECT count(*) FILTER (WHERE hide_phone) || '' / '' || count(*) FILTER (WHERE NOT hide_phone)'
                     || ' || '' / '' || count(*) FILTER (WHERE hide_phone IS NULL) AS x FROM public.profiles',
                     false, true, '')))[1]::text END,
         'bilgi: false olanların numarası get_callable_phone ile (saatte 20 farklı kişi sınırıyla) alınabilir'

  -- U. Push gönderen / token okuyan fonksiyonlar (01 adım 9b) -------------
  UNION ALL
  SELECT 'U push/token fonksiyon', f.imza,
         'secdef=' || f.prosecdef || ' | donus=' || f.donus
           || ' | anon=' || has_function_privilege('anon', f.oid, 'EXECUTE')
           || ' | auth=' || has_function_privilege('authenticated', f.oid, 'EXECUTE'),
         CASE WHEN f.donus = 'trigger' THEN 'tetikleyici fonksiyonu: 9b dokunmaz'
              WHEN f.proname = ANY (ARRAY['get_or_create_conversation', 'clear_conversation', 'delete_direct_message',
                     'mark_conversation_as_read', 'delete_conversation', 'touch_last_seen', 'get_callable_phone',
                     'delete_room_message', 'reserve_pin', 'submit_ban_appeal', 'delete_user_account',
                     'sync_revenuecat_subscription', 'request_payment', 'filter_banned_words', 'get_my_profile_private',
                     'approve_payment_request', 'reject_payment_request', 'admin_get_logs', 'is_admin', 'is_blocked'])
                   THEN 'İSTEMCİ çağırıyor: 9b dokunmaz'
              ELSE 'istemci çağırmıyor: auth=true ise 9b authenticated/anon EXECUTE yetkisini kaldırır (politika/view/INVOKER kullanıyorsa atlar)' END
  FROM fn f
  WHERE f.proname NOT ILIKE '%hook%'
    AND (f.prosrc ILIKE '%push_token%' OR f.prosrc ILIKE '%net.http%' OR f.prosrc ILIKE '%http_post%'
         OR f.prosrc ILIKE '%exp.host%' OR f.prosrc ILIKE '%send_expo_push%' OR f.prosrc ILIKE '%send_push_notification%'
         OR f.proname ILIKE '%push%' OR f.donus = 'profiles'
         OR f.prosrc ~* 'to_jsonb\(\s*p\s*\)|row_to_json\(\s*p\s*\)|select\s+\*\s+from\s+(public\.)?profiles')

  -- V. profiles okuyan SECURITY INVOKER fonksiyonlar ----------------------
  --    01'deki tablo düzeyi REVOKE'tan sonra bunlar çağıranın yetkisiyle çalışır:
  --    SELECT * / %ROWTYPE / push_token okuyan varsa "permission denied" alır.
  UNION ALL
  SELECT 'V invoker->profiles', f.imza,
         'donus=' || f.donus
           || ' | select_yildiz=' || (f.prosrc ~* 'select\s+\*\s+(into\s+(strict\s+)?[a-z_0-9.]+\s+)?from\s+(public\.)?profiles\M')
           || ' | rowtype=' || (f.prosrc ~* '\m(public\.)?profiles\s*%\s*rowtype')
           || ' | push_token=' || (f.prosrc ILIKE '%push_token%')
           || ' | tum_satir_json=' || (f.prosrc ~* '(to_jsonb|row_to_json)\(\s*[a-z_]+\s*\)'),
         CASE WHEN f.donus = 'trigger'
              THEN 'TETİKLEYİCİ: select_yildiz/rowtype/push_token true ise 01 bunu durdurur; tum_satir_json true ise elle inceleyin (mesaj gönderme kırılabilir)'
              ELSE 'select_yildiz/rowtype/push_token true ise 01 durur; tum_satir_json true ise elle inceleyin' END
  FROM fn f
  WHERE NOT f.prosecdef
    AND f.prosrc ~* '\m(public\.)?profiles\M'

  -- W. profiles.phone üzerindeki index'ler (pg_constraint'te görünmeyenler dahil)
  UNION ALL
  SELECT 'W phone index', i.indexrelid::regclass::text,
         'unique=' || i.indisunique || ' | ' || pg_get_indexdef(i.indexrelid),
         'unique=true ise: yeni uygulama 01''den ÖNCE yayınlanmamalı (numara silinince '''' yazılır, ikinci kullanıcıda çakışır). 01 sonrası phone hep NULL, sorun yok'
  FROM pg_index i
  WHERE i.indrelid = 'public.profiles'::regclass
    AND pg_get_indexdef(i.indexrelid) ~* '\mphone\M'

  -- X. Silinmiş mesajları 02b'den sonra görmeye başlayacak olanlar ---------
  --    SECURITY DEFINER fonksiyonlar zaten RLS'i atlıyordu (değişiklik yok).
  --    INVOKER fonksiyonlar ve security_invoker view'lar 02b sonrası silinmiş
  --    satırları da görür (içerik boş, is_deleted = true).
  UNION ALL
  SELECT 'X silinmis gorur', f.imza,
         'secdef=' || f.prosecdef || ' | is_deleted_filtresi=' || (f.prosrc ILIKE '%is_deleted%'),
         CASE WHEN f.prosecdef AND f.prosrc NOT ILIKE '%is_deleted%'
                THEN 'bilgi: RLS''i zaten atlıyordu, silinmişleri 02''den önce de görüyordu (ör. silinmiş mesaja pin). 02 değiştirmez'
              WHEN f.prosecdef THEN ''
              WHEN f.prosrc ILIKE '%is_deleted%' THEN 'INVOKER ama is_deleted geçiyor: filtreyi elle doğrulayın'
              ELSE 'DİKKAT: INVOKER ve is_deleted filtresi yok -> 02b sonrası silinmiş mesajları da sayar/döndürür' END
  FROM fn f
  WHERE f.prosrc ~* '\m(public\.)?(messages|direct_messages)\M'
    AND f.donus <> 'trigger'

  UNION ALL
  SELECT 'X silinmis gorur (view)', c.oid::regclass::text,
         'security_invoker=' || coalesce((SELECT option_value FROM pg_options_to_table(c.reloptions)
                                          WHERE option_name = 'security_invoker'), 'yok/false')
           || ' | is_deleted_filtresi=' || (pg_get_viewdef(c.oid, true) ILIKE '%is_deleted%'),
         'security_invoker=true ve filtre yoksa 02b sonrası silinmişleri de gösterir; false ise view zaten RLS''siz (sahip yetkisi) çalışıyordu'
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
    AND pg_get_viewdef(c.oid, true) ~* '\m(public\.)?(messages|direct_messages)\M'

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
  SELECT 'O onceki calisma', 'public.telefon_sorgu_kaydi',
         (to_regclass('public.telefon_sorgu_kaydi') IS NOT NULL)::text, 'ilk uygulamadan önce false'
  UNION ALL
  SELECT 'O onceki calisma', 'public.direct_messages_alici_korumasi()',
         (to_regprocedure('public.direct_messages_alici_korumasi()') IS NOT NULL)::text, 'ilk uygulamadan önce false'
  UNION ALL
  SELECT 'O onceki calisma', 'public.get_my_profile_private()',
         (to_regprocedure('public.get_my_profile_private()') IS NOT NULL)::text, 'ilk uygulamadan önce false'

) x
ORDER BY bolum, nesne;
