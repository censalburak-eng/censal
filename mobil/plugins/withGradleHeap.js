// R8 (enableMinifyInReleaseBuilds) varsayılan 2 GB Gradle belleğiyle "Java heap space" hatası veriyor.
// prebuild'in ürettiği android/gradle.properties içindeki org.gradle.jvmargs değerini yükseltir
// (EAS ve yerel derlemede aynı ayar geçerli olsun diye config plugin olarak).
const { withGradleProperties } = require('expo/config-plugins');

const JVM_ARGS = '-Xmx4g -XX:MaxMetaspaceSize=1g';

module.exports = function withGradleHeap(config) {
  return withGradleProperties(config, (cfg) => {
    const props = cfg.modResults.filter(
      (item) => !(item.type === 'property' && item.key === 'org.gradle.jvmargs')
    );
    props.push({ type: 'property', key: 'org.gradle.jvmargs', value: JVM_ARGS });
    cfg.modResults = props;
    return cfg;
  });
};
