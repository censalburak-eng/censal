import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme';

type JumpToLatestButtonProps = {
  visible: boolean;
  onPress: () => void;
};

/** Kullanıcı yukarıdayken yeni mesaj gelince listenin sağ altında görünen "en alta in" düğmesi. */
export const JumpToLatestButton: React.FC<JumpToLatestButtonProps> = ({ visible, onPress }) => {
  const { colors } = useTheme();
  if (!visible) return null;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="↓"
      hitSlop={8}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: colors.surfaceElevated,
          borderColor: colors.border,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <Ionicons name="arrow-down" size={20} color={colors.primaryText} />
    </Pressable>
  );
};

const styles = StyleSheet.create({
  button: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
