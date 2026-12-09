-- 04 geri al · Çevrim içi ayarı sütunlarını kaldırır.
-- ÖNCE uygulamanın bu sütunları okumayan sürümüne dönüldüğünden emin ol
-- (yeni sürüm sütun yoksa çevrim içini varsayılan olarak AÇIK gösterir, çökmez).
alter table public.app_settings
  drop column if exists show_online_count,
  drop column if exists online_hidden_text;
