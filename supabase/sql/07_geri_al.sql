-- 07 geri al: ücretli mavi tik altyapısını kaldırır, koruma tetiğini 05 haline döndürür.
-- Satın almayla açılmış tikler KAPATILIR (kaynak bilgisi silineceği için).
begin;

select cron.unschedule(jobid) from cron.job where jobname = 'mavi_tik_suresi_bitenler';

drop function if exists public.mavi_tik_webhook(text, jsonb);
drop function if exists public.mavi_tik_durumum();
drop function if exists public.admin_mavi_tik_kaynaklari();
drop function if exists censal_gizli.webhook_anahtari_ayarla(text);

update public.profiles set is_verified = false where verified_source = 'satin_alim';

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
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.is_verified := false;
    new.verified_at := null;
  else
    new.is_verified := old.is_verified;
    new.verified_at := old.verified_at;
  end if;
  return new;
end
$$;
revoke all on function public.profiles_mavi_tik_koru() from public, anon, authenticated;

alter table public.profiles drop constraint if exists profiles_verified_source_chk;
alter table public.profiles drop column if exists verified_source, drop column if exists verified_until;

-- Olay kaydı ve anahtar tablosu: istenirse elle silinir (kanıt olarak tutulur)
-- drop schema censal_gizli cascade;

commit;
