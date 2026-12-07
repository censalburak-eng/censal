// Uygulama kapalıyken (görev son uygulamalarda dururken süreç sonlanmışsa) bildirime dokunulunca
// Android aktiviteyi eski intent ile yeniden kurar ve bildirimin FCM verisini hemen ardından
// onNewIntent ile verir. Expo'nun ReactActivityDelegateWrapper.onNewIntent'i uygulama yüklenmeyi
// bitirmeden gelen intent'i yok saydığı için bildirim yanıtı JS'e hiç ulaşmıyor, kullanıcı DM yerine
// ana sayfada kalıyordu. Bu eklenti MainActivity.onNewIntent'te FCM verisini doğrudan
// expo-notifications'a iletir; google.message_id'yi intent'ten çıkararak kütüphanenin aynı yanıtı
// ikinci kez işlemesini önler.
const { withMainActivity } = require('expo/config-plugins');

const MARKER = '// censal: bildirim intent düzeltmesi';

const METHOD = `
  ${MARKER}
  override fun onNewIntent(intent: android.content.Intent) {
    val extras = intent.extras
    if (extras != null &&
        extras.containsKey("google.message_id") &&
        !extras.containsKey(expo.modules.notifications.service.NotificationsService.NOTIFICATION_RESPONSE_KEY) &&
        !extras.containsKey(expo.modules.notifications.service.NotificationsService.TEXT_INPUT_NOTIFICATION_RESPONSE_KEY)) {
      expo.modules.notifications.notifications.NotificationManager.onNotificationResponseFromExtras(extras)
      intent.removeExtra("google.message_id")
    }
    super.onNewIntent(intent)
  }
`;

module.exports = function withNotificationIntentFix(config) {
  return withMainActivity(config, (cfg) => {
    const { modResults } = cfg;
    if (modResults.language !== 'kt') {
      throw new Error('withNotificationIntentFix: MainActivity Kotlin bekleniyordu');
    }
    if (modResults.contents.includes(MARKER)) return cfg;

    const anchor = /override fun getMainComponentName\(\): String = "main"\n/;
    if (!anchor.test(modResults.contents)) {
      throw new Error('withNotificationIntentFix: MainActivity içinde getMainComponentName bulunamadı');
    }
    modResults.contents = modResults.contents.replace(anchor, (m) => m + METHOD);
    return cfg;
  });
};
