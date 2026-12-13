-- 06 geri al: isimde tik temizleme tetiğini ve fonksiyonlarını kaldırır.
-- Veri değiştirmez (06 mevcut satırlara dokunmamıştı).
drop trigger if exists b_profiles_isim_tik_temizle on public.profiles;
drop function if exists public.profiles_isim_tik_temizle();
drop function if exists public.isimden_tik_temizle(text);
