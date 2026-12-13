import React from "react";
import { Ionicons } from "@expo/vector-icons";
import { useI18n } from "../../i18n";

/** Admin panelinden verilen "onaylı hesap" işareti (mavi tik). */
export const VERIFIED_BLUE = "#1D9BF0";

export const VerifiedBadge: React.FC<{ size?: number }> = ({ size = 13 }) => {
  const { t } = useI18n();
  return (
    <Ionicons
      name="checkmark-circle"
      size={size}
      color={VERIFIED_BLUE}
      accessibilityLabel={t.messageItem.verified}
    />
  );
};
