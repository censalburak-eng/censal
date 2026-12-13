import React from "react";
import { View, Text, Animated } from "react-native";
import { useTheme } from "../../theme";
import { tokens } from "../../theme/tokens";

/** Tarih balonu (ayraç ve kaydırırken üstte çıkan etiket aynı görünümü kullanır). */
const DatePill: React.FC<{ label: string; floating?: boolean }> = ({ label, floating }) => {
  const { colors, isDark } = useTheme();
  return (
    <View
      style={{
        backgroundColor: isDark ? "#182229" : colors.surface,
        borderColor: colors.border,
        borderWidth: isDark ? 0 : 1,
        borderRadius: tokens.moderateScale(8),
        paddingHorizontal: tokens.scale(10),
        paddingVertical: tokens.verticalScale(3),
        ...(floating
          ? {
              shadowColor: "#000",
              shadowOpacity: 0.12,
              shadowRadius: 3,
              shadowOffset: { width: 0, height: 1 },
              elevation: 2,
            }
          : null),
      }}
    >
      <Text
        style={{
          color: colors.muted,
          fontSize: tokens.moderateScale(11.5),
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </View>
  );
};

/** Mesaj akışında gün değişince ortada görünen küçük tarih etiketi (WhatsApp tarzı). */
export const DateSeparator: React.FC<{ label: string }> = ({ label }) => (
  <View
    style={{
      alignItems: "center",
      marginTop: tokens.verticalScale(10),
      marginBottom: tokens.verticalScale(6),
    }}
    accessibilityRole="header"
  >
    <DatePill label={label} />
  </View>
);

/**
 * Kullanıcı kaydırırken listenin üstünde, ekrandaki en üst mesajın tarihini gösterir.
 * Kaydırma bitince kendiliğinden kaybolur (görünürlüğü useFloatingDayLabel yönetir).
 */
export const FloatingDateLabel: React.FC<{ label: string | null; opacity: Animated.Value }> = ({
  label,
  opacity,
}) => {
  if (!label) return null;
  return (
    <Animated.View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        top: tokens.verticalScale(8),
        left: 0,
        right: 0,
        alignItems: "center",
        opacity,
      }}
    >
      <DatePill label={label} floating />
    </Animated.View>
  );
};
