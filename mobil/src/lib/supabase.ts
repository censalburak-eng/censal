import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';
import { supabaseTelemetry } from './supabaseLogger';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_KEY ?? '';

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
  global: {
    fetch: (input: RequestInfo | URL, options?: RequestInit) =>
      supabaseTelemetry.interceptFetch(input as RequestInfo | URL, options as RequestInit),
  },
});

// Supabase'in React Native için önerdiği desen: uygulama öndeyken oturum token'ını otomatik
// yenile, arka plandayken durdur. Arka planda zamanlayıcılar donduğu için token süresi dolmuş
// olarak öne gelinebiliyor; startAutoRefresh öne gelir gelmez token'ı tazeler (realtime dahil).
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      supabase.auth.startAutoRefresh();
    } else {
      supabase.auth.stopAutoRefresh();
    }
  });
}

export { supabaseTelemetry };
