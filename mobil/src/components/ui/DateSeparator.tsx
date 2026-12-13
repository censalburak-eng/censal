import React from "react";
import { View, Text } from "react-native";
import { useTheme } from "../../theme";
import { tokens } from "../../theme/tokens";

/** Mesaj akışında gün değişince ortada görünen küçük tarih etiketi (WhatsApp tarzı). */
export const DateSeparator: React.FC<{ label: string }> = ({ label }) => {
  const { colors, isDark } = useTheme();
  return (
    <View
      style={{
        alignItems: "center",
        marginTop: tokens.verticalScale(10),
        marginBottom: tokens.verticalScale(6),
      }}
      accessibilityRole="header"
    >
      <View
        style={{
          backgroundColor: isDark ? "#182229" : colors.surface,
          borderColor: colors.border,
          borderWidth: isDark ? 0 : 1,
          borderRadius: tokens.moderateScale(8),
          paddingHorizontal: tokens.scale(10),
          paddingVertical: tokens.verticalScale(3),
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
    </View>
  );
};
