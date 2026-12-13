import React from "react";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useI18n } from "../../i18n";

/** Admin panelinden verilen "onaylı hesap" işareti (mavi tik). */
export const VERIFIED_BLUE = "#1D9BF0";

// Paneldeki rozetle aynı şekil: tırtıklı kenarlı rozetin içinde tik
export const VerifiedBadge: React.FC<{ size?: number }> = ({ size = 14 }) => {
  const { t } = useI18n();
  return (
    <MaterialCommunityIcons
      name="check-decagram-outline"
      size={size}
      color={VERIFIED_BLUE}
      accessibilityLabel={t.messageItem.verified}
    />
  );
};
