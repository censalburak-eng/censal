-- 06: İsimde tik işareti yasak (sahte mavi tik önlemi)
--
-- Ad/soyad yazılırken tik benzeri işaretler (✓ ✔ ☑ ✅ 🗸 🗹 √ ve emoji biçimleri) otomatik silinir.
-- Hata vermez: Google ile girişte isim hesaptan gelir, hata verseydi o kullanıcı kayıt olamazdı.
-- Diğer emojiler ve karakterler serbest. Mevcut satırlara dokunmaz (kontrolde tik içeren isim yoktu).
-- Uygulama sürümünden bağımsız: eski sürümler dahil herkese anında geçerli.
-- Geri almak için: 06_geri_al.sql
--
-- UYGULANDI 2026-12-13 (veri değişmedi; gerçek satırda rollback'li test: tik silindi).

-- Karakterler kodla yazıldı (görünmez varyasyon seçicileri dosyada kaybolmasın):
-- ✓ 10003, ✔ 10004, ☑ 9745, ✅ 9989, 🗸 128504, 🗹 128505, √ 8730; ardından gelen FE0E/FE0F de silinir
create or replace function public.isimden_tik_temizle(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    btrim(regexp_replace(
      regexp_replace(
        p,
        '[' || chr(10003) || chr(10004) || chr(9745) || chr(9989) || chr(128504) || chr(128505) || chr(8730) || ']'
          || '[' || chr(65038) || chr(65039) || ']?',
        '',
        'g'
      ),
      '\s{2,}', ' ', 'g'
    )),
    ''
  );
$$;

create or replace function public.profiles_isim_tik_temizle()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ad text;
begin
  if new.first_name is not null then
    v_ad := public.isimden_tik_temizle(new.first_name);
    if v_ad is null then
      -- İsim tamamen tikten oluşuyorsa boş bırakma: eski ad, yoksa "Kullanıcı"
      v_ad := coalesce(case when tg_op = 'UPDATE' then old.first_name end, 'Kullanıcı');
    end if;
    new.first_name := v_ad;
  end if;
  if new.last_name is not null then
    new.last_name := public.isimden_tik_temizle(new.last_name);
  end if;
  return new;
end;
$$;

-- Ad sırası: a_profiles_mavi_tik_koru'dan sonra, trg_protect_profile_fields'tan önce çalışır
drop trigger if exists b_profiles_isim_tik_temizle on public.profiles;
create trigger b_profiles_isim_tik_temizle
  before insert or update of first_name, last_name on public.profiles
  for each row execute function public.profiles_isim_tik_temizle();

-- Doğrulama
do $$
begin
  if public.isimden_tik_temizle('Ali ' || chr(10004) || chr(65039) || ' Veli') <> 'Ali Veli' then
    raise exception '06 doğrulama: tik silinmedi';
  end if;
  if public.isimden_tik_temizle('Ayşe' || chr(9989)) <> 'Ayşe' then
    raise exception '06 doğrulama: ✅ silinmedi';
  end if;
  if public.isimden_tik_temizle('Şeyma ' || chr(10084) || chr(65039)) <> 'Şeyma ' || chr(10084) || chr(65039) then
    raise exception '06 doğrulama: diğer emoji bozuldu';
  end if;
  if public.isimden_tik_temizle('Burak (Makine/Sanayi)') <> 'Burak (Makine/Sanayi)' then
    raise exception '06 doğrulama: parantezli isim bozuldu';
  end if;
  if public.isimden_tik_temizle(chr(10004)) is not null then
    raise exception '06 doğrulama: sadece tikten oluşan isim boşalmadı';
  end if;
end;
$$;
