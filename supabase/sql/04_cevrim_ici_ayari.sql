-- 04 · Çevrim içi sayısı aç/kapa (panelden)
-- Sadece EKLEME yapar: app_settings tablosuna iki yeni sütun. Mevcut veriye dokunmaz.
-- Geri almak için: 04_geri_al.sql

-- UYGULANDI: 2026-12-09 23:30 (Supabase SQL Editor). Yedek tabloda RLS açık.
-- 1) Yedek (tek satırlık tablo)
create schema if not exists censal_yedek;
create table censal_yedek.app_settings_20261209_2330 as
  select * from public.app_settings;
alter table censal_yedek.app_settings_20261209_2330 enable row level security;

-- 2) Yeni ayarlar
alter table public.app_settings
  add column if not exists show_online_count boolean not null default true,
  add column if not exists online_hidden_text text not null default 'Sohbet ve ilan odası';

-- 3) Kontrol
select id, free_mode, show_online_count, online_hidden_text from public.app_settings;
