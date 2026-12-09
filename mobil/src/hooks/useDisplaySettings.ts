import { useQuery } from '@tanstack/react-query';
import {
  DEFAULT_DISPLAY_SETTINGS,
  displaySettingsKeys,
  fetchDisplaySettings,
  getCachedDisplaySettings,
} from '../api/settingsApi';
import { useI18n } from '../i18n';

/**
 * Panelden yönetilen görünüm ayarları.
 * showOnline: false ise odalarda çevrim içi sayısı ve yeşil nokta gizlenir,
 * yerine hiddenText (panelde yazılan metin, boşsa dil dosyasındaki varsayılan) gösterilir.
 * showOnline: true iken de odada 0 kişi varsa sayı yerine hiddenText yazılır
 * (bu kural RoomCard / ChatRoomHeader içinde uygulanır).
 */
export const useDisplaySettings = () => {
  const { t } = useI18n();
  const query = useQuery({
    queryKey: displaySettingsKeys.all,
    queryFn: fetchDisplaySettings,
    placeholderData: getCachedDisplaySettings,
    staleTime: 1000 * 30,
    gcTime: 1000 * 60 * 10,
    refetchOnMount: 'always',
    // Panelde değişiklik açık uygulamalara da en geç 1 dk içinde yansısın (tek satırlık hafif sorgu)
    refetchInterval: 1000 * 60,
  });

  const data = query.data ?? DEFAULT_DISPLAY_SETTINGS;

  return {
    showOnline: data.show_online_count,
    hiddenText: data.online_hidden_text || t.rooms.onlineHiddenDefault,
  };
};
