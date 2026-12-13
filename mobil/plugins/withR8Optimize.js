// Play Console uyarısı: "R8 yapılandırmanız bellek kullanımının artmasına ve performansın düşmesine yol açıyor".
// Sebep: Expo şablonu release'te getDefaultProguardFile("proguard-android.txt") kullanıyor; bu dosya
// R8 optimizasyonlarını kapatır (-dontoptimize). "proguard-android-optimize.txt" aynı kuralları
// optimizasyon açık olarak verir. Kütüphanelerin kendi proguard kuralları (consumer rules) aynen geçerli.
// prebuild'in ürettiği android/app/build.gradle'da bu satırı değiştirir (EAS ve yerel derlemede aynı).
const { withAppBuildGradle } = require('expo/config-plugins');

const FROM = 'getDefaultProguardFile("proguard-android.txt")';
const TO = 'getDefaultProguardFile("proguard-android-optimize.txt")';

module.exports = function withR8Optimize(config) {
  return withAppBuildGradle(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (src.includes(FROM)) {
      cfg.modResults.contents = src.split(FROM).join(TO);
    } else if (!src.includes(TO)) {
      throw new Error('withR8Optimize: build.gradle içinde proguard satırı bulunamadı; Expo şablonu değişmiş olabilir.');
    }
    return cfg;
  });
};
