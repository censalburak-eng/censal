/**
 * UserProfileSheet — Odada veya DM'de bir kişinin adına / fotoğrafına basınca açılan profil kartı.
 *
 * Mesajdan gelen ad, fotoğraf ve tik bilgisiyle hemen açılır; şehir bilgisi profilden çekilir.
 * Telefon numarası bilerek gösterilmez (iletişim DM üzerinden).
 */

import React, { useState } from 'react';
import { Modal, View, Text, Pressable, StyleSheet, Platform } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme';
import { tokens } from '../../theme/tokens';
import { useI18n } from '@/i18n';
import { supabase } from '../../lib/supabase';
import { CITIES_DATA } from '../../data/cities';
import { getUserColor } from '../../utils/userColors';
import { ImageViewerModal } from './ImageViewerModal';
import { VerifiedBadge, VERIFIED_BLUE } from './VerifiedBadge';
import { PlateBadge } from './PlateBadge';

export type UserProfileTarget = {
  userId: string;
  name?: string;
  avatarUrl?: string | null;
  isVerified?: boolean;
};

type UserProfileSheetProps = {
  target: UserProfileTarget | null;
  onClose: () => void;
  /** Verilirse "Mesaj gönder" butonu çıkar (odada). DM içinde verilmez. */
  onSendMessage?: (userId: string) => void;
};

type ProfileCardRow = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  city_id: string | number | null;
  is_verified: boolean | null;
};

const fetchProfileCard = async (userId: string): Promise<ProfileCardRow | null> => {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, first_name, last_name, avatar_url, city_id, is_verified')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return (data as ProfileCardRow | null) ?? null;
};

export const UserProfileSheet: React.FC<UserProfileSheetProps> = ({ target, onClose, onSendMessage }) => {
  const { colors, isDark } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const [isPhotoVisible, setIsPhotoVisible] = useState(false);

  const userId = target?.userId ?? '';
  const { data: profile } = useQuery({
    queryKey: ['profile-card', userId],
    queryFn: () => fetchProfileCard(userId),
    enabled: !!userId,
    staleTime: 60_000,
    retry: false,
  });

  if (!target) return null;

  const dbName = profile ? `${profile.first_name ?? ''} ${profile.last_name ?? ''}`.trim() : '';
  const name = dbName || target.name || t.userProfileCard.fallbackName;
  const avatarUrl = profile ? profile.avatar_url : target.avatarUrl ?? null;
  const isVerified = profile ? profile.is_verified === true : target.isVerified === true;
  // city_id veritabanında metin ("34") olarak tutuluyor; sayıya çevirip eşleştir.
  const cityIdNum = profile?.city_id != null ? Number(profile.city_id) : NaN;
  const city = Number.isFinite(cityIdNum) ? CITIES_DATA.find((c) => c.id === cityIdNum) : undefined;
  const initial = (name[0] ?? 'U').toLocaleUpperCase(t.common.locale);
  const avatarSize = tokens.scale(88);

  const handleClose = () => {
    setIsPhotoVisible(false);
    onClose();
  };

  return (
    <Modal visible transparent animationType="slide" statusBarTranslucent onRequestClose={handleClose}>
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.55)' }]} onPress={handleClose} />

      {avatarUrl ? (
        <ImageViewerModal
          visible={isPhotoVisible}
          imageUrl={avatarUrl}
          title={name}
          onClose={() => setIsPhotoVisible(false)}
        />
      ) : null}

      <View
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: colors.surface,
          borderTopLeftRadius: tokens.moderateScale(24),
          borderTopRightRadius: tokens.moderateScale(24),
          borderTopWidth: 1,
          borderTopColor: colors.border,
          paddingTop: tokens.verticalScale(tokens.spacing.md),
          paddingBottom: Math.max(insets.bottom, Platform.OS === 'ios' ? 24 : 16) + tokens.verticalScale(8),
          paddingHorizontal: tokens.scale(tokens.spacing.xl),
          alignItems: 'center',
          gap: tokens.verticalScale(tokens.spacing.sm),
        }}
      >
        <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: tokens.verticalScale(6) }} />

        {/* Fotoğraf */}
        <Pressable
          onPress={() => { if (avatarUrl) setIsPhotoVisible(true); }}
          disabled={!avatarUrl}
          accessibilityRole="imagebutton"
          accessibilityLabel={t.userProfileCard.photoA11y}
          style={{
            width: avatarSize,
            height: avatarSize,
            borderRadius: avatarSize / 2,
            overflow: 'hidden',
            backgroundColor: avatarUrl ? colors.surfaceElevated : getUserColor(target.userId, isDark),
            alignItems: 'center',
            justifyContent: 'center',
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          {avatarUrl ? (
            <Image source={{ uri: avatarUrl }} style={{ width: '100%', height: '100%' }} contentFit="cover" transition={150} cachePolicy="memory-disk" />
          ) : (
            <Text style={{ color: '#FFFFFF', fontSize: tokens.moderateScale(32), fontWeight: tokens.typography.fontWeight.heavy }}>
              {initial}
            </Text>
          )}
        </Pressable>

        {/* Ad + tik */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', marginTop: tokens.verticalScale(4) }}>
          <Text
            style={{
              color: colors.text,
              fontSize: tokens.moderateScale(tokens.typography.fontSize.xl),
              fontWeight: tokens.typography.fontWeight.bold,
              flexShrink: 1,
            }}
            numberOfLines={1}
          >
            {name}
          </Text>
          {isVerified ? <VerifiedBadge size={tokens.moderateScale(20)} /> : null}
        </View>

        {/* Şehir */}
        {city ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <PlateBadge code={city.plateCode} size="sm" />
            <Text style={{ color: colors.muted, fontSize: tokens.moderateScale(tokens.typography.fontSize.base) }}>
              {city.name}
            </Text>
          </View>
        ) : null}

        {/* Destekçi satırı */}
        {isVerified ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              alignSelf: 'stretch',
              marginTop: tokens.verticalScale(4),
              paddingHorizontal: tokens.scale(tokens.spacing.md),
              paddingVertical: tokens.verticalScale(10),
              borderRadius: tokens.moderateScale(tokens.radii.lg),
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.bg,
            }}
          >
            <Ionicons name="shield-checkmark" size={18} color={VERIFIED_BLUE} />
            <Text style={{ color: colors.text, fontSize: tokens.moderateScale(tokens.typography.fontSize.sm), flex: 1 }}>
              {t.userProfileCard.supporter}
            </Text>
          </View>
        ) : null}

        {/* Butonlar */}
        <View style={{ flexDirection: 'row', gap: tokens.scale(tokens.spacing.sm), alignSelf: 'stretch', marginTop: tokens.verticalScale(tokens.spacing.sm) }}>
          <Pressable
            onPress={handleClose}
            style={({ pressed }) => ({
              flex: 1,
              paddingVertical: tokens.verticalScale(tokens.spacing.md),
              borderRadius: tokens.moderateScale(tokens.radii.lg),
              backgroundColor: pressed ? colors.surfaceElevated : colors.bg,
              borderWidth: 1,
              borderColor: colors.border,
              alignItems: 'center',
            })}
          >
            <Text style={{ color: colors.text, fontWeight: tokens.typography.fontWeight.semibold, fontSize: tokens.moderateScale(tokens.typography.fontSize.base) }}>
              {t.userProfileCard.close}
            </Text>
          </Pressable>

          {onSendMessage ? (
            <Pressable
              onPress={() => {
                const id = target.userId;
                handleClose();
                onSendMessage(id);
              }}
              style={({ pressed }) => ({
                flex: 1,
                paddingVertical: tokens.verticalScale(tokens.spacing.md),
                borderRadius: tokens.moderateScale(tokens.radii.lg),
                backgroundColor: pressed ? colors.primaryPressed : colors.primary,
                flexDirection: 'row',
                justifyContent: 'center',
                alignItems: 'center',
                gap: 6,
              })}
            >
              <Ionicons name="chatbubble-ellipses-outline" size={17} color="#FFFFFF" />
              <Text style={{ color: '#FFFFFF', fontWeight: tokens.typography.fontWeight.bold, fontSize: tokens.moderateScale(tokens.typography.fontSize.base) }}>
                {t.userProfileCard.sendMessage}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
};
