import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import { AppSettings } from '../types/settings.types';
import { mapDatabaseError } from '../lib/errors';

const SETTINGS_CACHE_KEY = '@app_settings_cache';
let memorySettingsCache: AppSettings | null = null;

AsyncStorage.getItem(SETTINGS_CACHE_KEY).then((raw) => {
  if (raw) {
    try {
      memorySettingsCache = JSON.parse(raw);
    } catch { }
  }
});

export const settingsKeys = {
  all: ['app_settings'] as const,
};

export const getCachedAppSettings = (): AppSettings | undefined => {
  return memorySettingsCache ?? undefined;
};

export const fetchAppSettings = async (): Promise<AppSettings> => {
  const { data, error } = await supabase
    .from('app_settings')
    .select('id, free_mode, price_monthly, price_yearly, price_pin_24h, updated_at')
    .limit(1)
    .single();

  if (error) {
    if (memorySettingsCache) return memorySettingsCache;
    throw mapDatabaseError(error);
  }

  const settings: AppSettings = {
    id: data.id,
    free_mode: data.free_mode ?? false,
    price_monthly: String(data.price_monthly ?? '99.99'),
    price_yearly: String(data.price_yearly ?? '999.99'),
    price_pin_24h: String(data.price_pin_24h ?? '300'),
  };

  memorySettingsCache = settings;
  AsyncStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(settings)).catch(() => { });

  return settings;
};

export const getAppSettings = fetchAppSettings;

// ---------------------------------------------------------------------------
// Görünüm ayarları (panelden): çevrim içi sayısı aç/kapa + kapalıyken yazan metin.
// Bilerek ayrı sorgu: bu sütunlar eksik/erişilemez olsa bile free_mode ve abonelik
// kontrolü (fetchAppSettings) etkilenmesin. Hata olursa son bilinen değer, o da yoksa
// eski davranış (çevrim içi AÇIK) kullanılır.
// ---------------------------------------------------------------------------
export type DisplaySettings = {
  show_online_count: boolean;
  online_hidden_text: string;
};

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  show_online_count: true,
  online_hidden_text: '',
};

const DISPLAY_CACHE_KEY = '@display_settings_cache';
let memoryDisplayCache: DisplaySettings | null = null;

AsyncStorage.getItem(DISPLAY_CACHE_KEY).then((raw) => {
  if (raw) {
    try {
      memoryDisplayCache = JSON.parse(raw);
    } catch { }
  }
});

export const displaySettingsKeys = {
  all: ['display_settings'] as const,
};

export const getCachedDisplaySettings = (): DisplaySettings | undefined => {
  return memoryDisplayCache ?? undefined;
};

export const fetchDisplaySettings = async (): Promise<DisplaySettings> => {
  const { data, error } = await supabase
    .from('app_settings')
    .select('show_online_count, online_hidden_text')
    .limit(1)
    .single();

  if (error || !data) {
    return memoryDisplayCache ?? DEFAULT_DISPLAY_SETTINGS;
  }

  const row = data as Partial<DisplaySettings>;
  const settings: DisplaySettings = {
    show_online_count: row.show_online_count !== false,
    online_hidden_text: (row.online_hidden_text ?? '').trim(),
  };

  memoryDisplayCache = settings;
  AsyncStorage.setItem(DISPLAY_CACHE_KEY, JSON.stringify(settings)).catch(() => { });

  return settings;
};
