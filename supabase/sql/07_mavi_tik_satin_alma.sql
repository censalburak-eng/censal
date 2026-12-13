-- 07 · Ücretli mavi tik (satın alma)
-- RevenueCat webhook'u -> panel (/api/revenuecat) -> bu dosyadaki mavi_tik_webhook RPC'si.
-- Satın alınca tik açılır, abonelik bitince/iade edilince kapanır. Panelden elle verilen tik
-- aynen çalışır; satın alma süresi bitince elle verilmiş tik ELLENMEZ.
--
-- Güvenlik: RPC herkese açık ama webhook'un Authorization değeri doğru değilse hiçbir şey yapmaz.
-- Değer veritabanında düz metin değil sha256 özeti olarak durur (censal_gizli.ayarlar).
-- Değeri ayarlamak için (SQL Editor'de, değer repoya yazılmaz):
--   select censal_gizli.webhook_anahtari_ayarla('<RevenueCat Authorization değeri>');
--
-- Tek transaction. Geri almak için: 07_geri_al.sql
--
-- UYGULANDI 2026-12-13 (yedek: censal_yedek.profiles_07_mavi_tik_satin; rollback'li uçtan uca test:
-- satın al -> tik açıldı, tekrar -> zaten_islendi, yanlış anahtar -> yetkisiz, iptal -> tik kaldı,
-- süre bitti -> tik kapandı, pin ürünü -> ilgisiz).

begin;

-- 1) Yedek
create schema if not exists censal_yedek;
create table censal_yedek.profiles_07_mavi_tik_satin as
  select id, is_verified, verified_at from public.profiles;
alter table censal_yedek.profiles_07_mavi_tik_satin enable row level security;

-- 2) Yeni sütunlar: tik nereden geldi, satın alındıysa ne zamana kadar
alter table public.profiles
  add column if not exists verified_source text,
  add column if not exists verified_until timestamptz;

alter table public.profiles drop constraint if exists profiles_verified_source_chk;
alter table public.profiles
  add constraint profiles_verified_source_chk
  check (verified_source is null or verified_source in ('admin', 'satin_alim'));

-- Mevcut tikler (varsa) panelden verilmiştir
update public.profiles set verified_source = 'admin'
  where is_verified and verified_source is null;

-- Bu iki sütun herkese açılmaz (kimin satın aldığı görünmesin). Okuma sadece aşağıdaki
-- mavi_tik_durumum() (kendi durumu) ve admin_mavi_tik_kaynaklari() (panel) ile.

-- 3) Koruma tetiği: yeni sütunlar da sadece admin/sunucu tarafından değişir.
--    Panelden tik verilince kaynak 'admin' olur; kaldırılınca hepsi temizlenir.
create or replace function public.profiles_mavi_tik_koru()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin') or public.is_admin() then
    if new.is_verified and (tg_op = 'INSERT' or not coalesce(old.is_verified, false)) then
      new.verified_at := coalesce(new.verified_at, now());
    elsif not new.is_verified then
      new.verified_at := null;
      new.verified_source := null;
      new.verified_until := null;
    end if;
    -- Panelden (admin oturumu) açılan tik elle verilmiştir
    if new.is_verified and new.verified_source is null then
      new.verified_source := 'admin';
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.is_verified := false;
    new.verified_at := null;
    new.verified_source := null;
    new.verified_until := null;
  else
    new.is_verified := old.is_verified;
    new.verified_at := old.verified_at;
    new.verified_source := old.verified_source;
    new.verified_until := old.verified_until;
  end if;
  return new;
end
$$;
revoke all on function public.profiles_mavi_tik_koru() from public, anon, authenticated;

-- 4) Gizli şema: webhook anahtarının özeti ve olay kaydı (uygulama/panel erişemez)
create schema if not exists censal_gizli;
revoke all on schema censal_gizli from public, anon, authenticated;

create table if not exists censal_gizli.ayarlar (
  anahtar text primary key,
  deger text not null,
  guncellendi timestamptz not null default now()
);
alter table censal_gizli.ayarlar enable row level security;

create table if not exists censal_gizli.mavi_tik_olaylar (
  olay_id text primary key,            -- RevenueCat event.id (aynı olay iki kez işlenmez)
  user_id uuid,
  tur text not null,
  urun text,
  bitis timestamptz,
  ortam text,                          -- PRODUCTION / SANDBOX
  sonuc text not null,
  ham jsonb not null,
  olusturuldu timestamptz not null default now()
);
alter table censal_gizli.mavi_tik_olaylar enable row level security;

create or replace function censal_gizli.webhook_anahtari_ayarla(p_deger text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into censal_gizli.ayarlar (anahtar, deger)
  values ('revenuecat_webhook_sha256', encode(extensions.digest(p_deger, 'sha256'), 'hex'))
  on conflict (anahtar) do update set deger = excluded.deger, guncellendi = now();
$$;
revoke all on function censal_gizli.webhook_anahtari_ayarla(text) from public, anon, authenticated;

-- 5) Webhook RPC'si (panelin sunucu tarafı çağırır)
create or replace function public.mavi_tik_webhook(p_auth text, p_event jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ozet text;
  v_olay_id text := p_event->>'id';
  v_tur text := upper(coalesce(p_event->>'type', ''));
  v_user uuid;
  v_urun text := p_event->>'product_id';
  v_bitis timestamptz;
  v_bizim boolean;
  v_sonuc text;
  v_profil public.profiles%rowtype;
begin
  select deger into v_ozet from censal_gizli.ayarlar where anahtar = 'revenuecat_webhook_sha256';
  if v_ozet is null or p_auth is null
     or encode(extensions.digest(p_auth, 'sha256'), 'hex') <> v_ozet then
    return 'yetkisiz';
  end if;

  if v_olay_id is null then
    return 'olay_id_yok';
  end if;
  if exists (select 1 from censal_gizli.mavi_tik_olaylar where olay_id = v_olay_id) then
    return 'zaten_islendi';
  end if;

  -- Bu olay mavi tikle mi ilgili? (yetki adı ya da ürün kimliği)
  v_bizim := coalesce(p_event->'entitlement_ids', '[]'::jsonb) ? 'mavi_tik'
             or coalesce(v_urun, '') like 'censal_mavi_tik%';

  -- Uygulama Purchases.logIn(supabase user id) yapıyor: app_user_id = profil id
  begin
    v_user := (p_event->>'app_user_id')::uuid;
  exception when others then
    v_user := null;
  end;

  if (p_event->>'expiration_at_ms') is not null then
    v_bitis := to_timestamp((p_event->>'expiration_at_ms')::bigint / 1000.0);
  end if;

  if not v_bizim then
    v_sonuc := 'ilgisiz';
  elsif v_user is null then
    v_sonuc := 'kullanici_gecersiz';
  else
    select * into v_profil from public.profiles where id = v_user;
    if not found then
      v_sonuc := 'profil_yok';
    elsif v_tur in ('INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'NON_RENEWING_PURCHASE', 'PRODUCT_CHANGE') then
      if v_bitis is not null and v_bitis <= now() then
        v_sonuc := 'suresi_gecmis';
      elsif v_profil.is_verified and v_profil.verified_source = 'admin' then
        -- Elle verilmiş tik zaten var: dokunma (kaldırılınca satın alma geçerli olsun diye kaydı tut)
        v_sonuc := 'elle_tikli_dokunulmadi';
      else
        update public.profiles
          set is_verified = true,
              verified_source = 'satin_alim',
              verified_until = v_bitis            -- tek seferlikte null = süresiz
          where id = v_user;
        v_sonuc := 'tik_acildi';
      end if;
    elsif v_tur = 'EXPIRATION'
          or (v_tur = 'CANCELLATION' and upper(coalesce(p_event->>'cancel_reason', '')) = 'CUSTOMER_SUPPORT') then
      -- Süre doldu ya da iade edildi. Sadece satın alınmış tik kapanır.
      if v_profil.verified_source = 'satin_alim' then
        update public.profiles set is_verified = false where id = v_user;
        v_sonuc := 'tik_kapandi';
      else
        v_sonuc := 'satin_alim_tiki_yok';
      end if;
    else
      -- CANCELLATION (yenileme kapatıldı), BILLING_ISSUE, TEST vb.: süre bitene kadar tik kalır
      v_sonuc := 'degisiklik_yok';
    end if;
  end if;

  insert into censal_gizli.mavi_tik_olaylar (olay_id, user_id, tur, urun, bitis, ortam, sonuc, ham)
  values (v_olay_id, v_user, v_tur, v_urun, v_bitis, p_event->>'environment', v_sonuc, p_event)
  on conflict (olay_id) do nothing;

  return v_sonuc;
end
$$;
revoke all on function public.mavi_tik_webhook(text, jsonb) from public;
grant execute on function public.mavi_tik_webhook(text, jsonb) to anon, authenticated;

-- 5b) Okuma fonksiyonları
create or replace function public.mavi_tik_durumum()
returns table (is_verified boolean, verified_source text, verified_until timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select p.is_verified, p.verified_source, p.verified_until
  from public.profiles p
  where p.id = auth.uid();
$$;
revoke all on function public.mavi_tik_durumum() from public, anon;
grant execute on function public.mavi_tik_durumum() to authenticated;

create or replace function public.admin_mavi_tik_kaynaklari()
returns table (id uuid, verified_source text, verified_until timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'yetkisiz';
  end if;
  return query
    select p.id, p.verified_source, p.verified_until
    from public.profiles p
    where p.is_verified;
end
$$;
revoke all on function public.admin_mavi_tik_kaynaklari() from public, anon;
grant execute on function public.admin_mavi_tik_kaynaklari() to authenticated;

-- 6) Emniyet: webhook kaçarsa süresi biten satın alma tikleri her gece kapanır (1 gün tolerans)
select cron.unschedule(jobid) from cron.job where jobname = 'mavi_tik_suresi_bitenler';
select cron.schedule(
  'mavi_tik_suresi_bitenler',
  '15 3 * * *',
  $$update public.profiles set is_verified = false
      where is_verified and verified_source = 'satin_alim'
        and verified_until is not null and verified_until < now() - interval '1 day'$$
);

-- 7) Doğrulama
do $$
begin
  if has_column_privilege('authenticated', 'public.profiles', 'verified_until', 'SELECT') then
    raise exception '07: verified_until herkese açık olmamalı';
  end if;
  if has_column_privilege('authenticated', 'public.profiles', 'push_token', 'SELECT') then
    raise exception '07: push_token okunabilir hale gelmiş, durduruldu';
  end if;
  if public.mavi_tik_webhook('yanlis', '{"id":"x","type":"INITIAL_PURCHASE"}'::jsonb) <> 'yetkisiz' then
    raise exception '07: yanlış anahtarla webhook reddedilmedi';
  end if;
end
$$;

commit;

select count(*) filter (where is_verified) as tikli,
       count(*) filter (where verified_source = 'admin') as elle,
       count(*) filter (where verified_source = 'satin_alim') as satin
from public.profiles;
