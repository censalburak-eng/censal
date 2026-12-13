import { supabase } from '../lib/supabase';

export type BlueTickStatus = {
  is_verified: boolean;
  /** 'admin' (panelden verildi) | 'satin_alim' (satın aldı) | null */
  verified_source: string | null;
  /** Satın alınan tikin bitişi; tek seferlik ya da panelden verilende null */
  verified_until: string | null;
};

export const blueTickKeys = {
  status: (userId?: string) => ['blueTick', 'status', userId ?? 'anon'] as const,
};

/** Kendi mavi tik durumu (supabase/sql/07: mavi_tik_durumum). */
export const getBlueTickStatus = async (): Promise<BlueTickStatus> => {
  const { data, error } = await supabase.rpc('mavi_tik_durumum');
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as Partial<BlueTickStatus> | undefined;
  return {
    is_verified: row?.is_verified === true,
    verified_source: row?.verified_source ?? null,
    verified_until: row?.verified_until ?? null,
  };
};
