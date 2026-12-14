import React, { useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, StatusBar, Platform, Linking } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PurchasesStoreProduct } from 'react-native-purchases';

import { useAuth } from '../hooks/useAuth';
import { useModal } from '../hooks/useModal';
import { useTheme } from '../theme';
import { tokens } from '../theme/tokens';
import { useI18n } from '../i18n';
import { AppButton, AppModal, BackButton, LoadingView } from '../components/ui';
import { VerifiedBadge, VERIFIED_BLUE } from '../components/ui/VerifiedBadge';
import {
  getBlueTickStoreProduct,
  getPurchaseErrorKind,
  hasBlueTickPurchase,
  prepareRevenueCatForUser,
  purchaseStoreProduct,
  restorePurchases,
} from '../lib/purchases';
import { getBlueTickStatus, blueTickKeys } from '../api/blueTickApi';
import { profileKeys } from '../hooks/useProfile';

// Satın almadan sonra webhook'un tiki açmasını bekleme süresi
const POLL_INTERVAL_MS = 2000;
const POLL_MAX_TRIES = 15;

const PLAY_SUBSCRIPTIONS_URL = 'https://play.google.com/store/account/subscriptions';

export const BlueTickScreen: React.FC = () => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { colors, isDark } = useTheme();
  const { t, isRTL, language } = useI18n();
  const { modalProps, show, hide } = useModal();
  const s = t.blueTickScreen;

  const rowDirection = isRTL ? 'row-reverse' : 'row';
  const textAlign = isRTL ? 'right' : 'left';

  const { data: status, isLoading: isStatusLoading, refetch: refetchStatus } = useQuery({
    queryKey: blueTickKeys.status(user?.id),
    queryFn: getBlueTickStatus,
    enabled: !!user?.id,
  });

  const [product, setProduct] = useState<PurchasesStoreProduct | null>(null);
  const [isProductLoading, setIsProductLoading] = useState(Platform.OS === 'android');
  const [busy, setBusy] = useState<'buy' | 'restore' | null>(null);
  const [waiting, setWaiting] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    if (Platform.OS === 'android') {
      (user?.id ? prepareRevenueCatForUser(user.id) : Promise.resolve())
        .then(() => getBlueTickStoreProduct())
        .then((p) => mountedRef.current && setProduct(p))
        .finally(() => mountedRef.current && setIsProductLoading(false));
    }
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Tik sunucuda açılır: birkaç saniye boyunca durumu yokla
  const waitForTick = async (): Promise<boolean> => {
    setWaiting(true);
    try {
      for (let i = 0; i < POLL_MAX_TRIES && mountedRef.current; i++) {
        const { data } = await refetchStatus();
        if (data?.is_verified) {
          if (user?.id) queryClient.invalidateQueries({ queryKey: profileKeys.detail(user.id) });
          return true;
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
      return false;
    } finally {
      if (mountedRef.current) setWaiting(false);
    }
  };

  const showResult = (ok: boolean) => {
    show({
      title: ok ? s.successTitle : s.title,
      message: ok ? s.successMessage : s.pendingMessage,
      actions: [{ label: t.common.ok, style: 'default', onPress: hide }],
    });
  };

  const showMessage = (message: string) => {
    show({ title: s.title, message, actions: [{ label: t.common.ok, style: 'default', onPress: hide }] });
  };

  // Google "bu hesap ürüne zaten sahip" dedi: alım bu Censal hesabına aitse geri yükleyip tiki
  // aç; başka bir Censal hesabına aitse (RevenueCat ilk alan hesapta tutuyor) bunu söyle.
  const resolveAlreadyOwned = async () => {
    const { customerInfo, error } = await restorePurchases();
    const ownedHere = !error && hasBlueTickPurchase(customerInfo);
    if (!ownedHere) {
      showMessage(s.otherAccount);
      return;
    }
    if (await waitForTick()) {
      showResult(true);
    } else {
      // Alım bu hesapta kayıtlı ama tik kapalı (ör. yönetim kaldırdı); webhook yeniden gelmez,
      // bu yüzden "birkaç dakika içinde görünecek" denmez
      showMessage(s.ownedInactive);
    }
  };

  const handleBuy = async () => {
    if (!product || busy) return;
    setBusy('buy');
    try {
      const { customerInfo, userCancelled, error } = await purchaseStoreProduct(product);
      if (userCancelled) return;
      const kind = getPurchaseErrorKind(error);
      if (kind === 'already_owned') {
        await resolveAlreadyOwned();
        return;
      }
      if (kind === 'other_account') {
        showMessage(s.otherAccount);
        return;
      }
      if (kind === 'pending') {
        showMessage(s.paymentPending);
        return;
      }
      if (error || !customerInfo) {
        showMessage(s.failed);
        return;
      }
      showResult(await waitForTick());
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleRestore = async () => {
    if (busy) return;
    setBusy('restore');
    try {
      const { customerInfo, error } = await restorePurchases();
      if (getPurchaseErrorKind(error) === 'other_account') {
        showMessage(s.otherAccount);
        return;
      }
      // Geri yüklenecek bir mavi tik alımı yoksa "ödemen alındı" deme
      if (error || !hasBlueTickPurchase(customerInfo)) {
        showMessage(s.restoreNotFound);
        return;
      }
      // Geri yükleme RevenueCat'e mevcut satın alımı yeniden bildirir; webhook tiki açar.
      // İade edilen alımlar RevenueCat geçmişinde kalmaya devam ediyor; bu yüzden tik
      // gelmezse "ödemen alındı" değil, "geri yüklenecek alım bulunamadı" denir.
      const ok = await waitForTick();
      if (ok) {
        showResult(true);
      } else {
        showMessage(s.restoreNotFound);
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const isActive = status?.is_verified === true;
  const isPurchased = isActive && status?.verified_source === 'satin_alim';
  const untilText = status?.verified_until
    ? new Date(status.verified_until).toLocaleDateString(language === 'tr' ? 'tr-TR' : language)
    : null;

  const header = (
    <View
      style={{
        flexDirection: rowDirection,
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: tokens.scale(tokens.spacing.base),
        paddingVertical: tokens.verticalScale(tokens.spacing.sm),
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        backgroundColor: colors.surface,
      }}
    >
      <BackButton onPress={() => router.back()} />
      <Text
        style={{
          fontSize: tokens.moderateScale(tokens.typography.fontSize.lg),
          fontWeight: tokens.typography.fontWeight.bold,
          color: colors.text,
        }}
      >
        {s.title}
      </Text>
      <View style={{ width: tokens.scale(40) }} />
    </View>
  );

  if (isStatusLoading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top', 'left', 'right', 'bottom']}>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.surface} />
        {header}
        <LoadingView />
      </SafeAreaView>
    );
  }

  const perks = [s.perk1, s.perk2, s.perk3];
  const cardStyle = {
    backgroundColor: colors.surface,
    borderRadius: tokens.radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: tokens.scale(tokens.spacing.lg),
  } as const;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top', 'left', 'right', 'bottom']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.surface} />
      {header}

      <ScrollView
        contentContainerStyle={{
          padding: tokens.scale(tokens.spacing.base),
          gap: tokens.verticalScale(tokens.spacing.lg),
          paddingBottom: tokens.verticalScale(tokens.spacing.xxl),
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Tanıtım */}
        <View style={[cardStyle, { alignItems: 'center', gap: tokens.verticalScale(tokens.spacing.sm) }]}>
          <VerifiedBadge size={44} />
          <Text
            style={{
              fontSize: tokens.moderateScale(tokens.typography.fontSize.lg),
              fontWeight: tokens.typography.fontWeight.bold,
              color: colors.text,
              textAlign: 'center',
            }}
          >
            {isActive ? s.activeTitle : s.heading}
          </Text>
          <Text
            style={{
              fontSize: tokens.moderateScale(tokens.typography.fontSize.sm),
              color: colors.muted,
              textAlign: 'center',
              lineHeight: 20,
            }}
          >
            {isActive
              ? isPurchased
                ? untilText
                  ? s.activeUntil(untilText)
                  : s.activeLifetime
                : s.activeByAdmin
              : s.description}
          </Text>
        </View>

        {/* Ne kazanırsın */}
        {!isActive && (
          <View style={[cardStyle, { gap: tokens.verticalScale(tokens.spacing.md) }]}>
            {perks.map((perk) => (
              <View key={perk} style={{ flexDirection: rowDirection, alignItems: 'center', gap: 10 }}>
                <Ionicons name="checkmark-circle-outline" size={20} color={VERIFIED_BLUE} />
                <Text
                  style={{
                    flex: 1,
                    fontSize: tokens.moderateScale(tokens.typography.fontSize.sm),
                    color: colors.text,
                    textAlign,
                  }}
                >
                  {perk}
                </Text>
              </View>
            ))}
          </View>
        )}

        {/* İşlemler */}
        <View style={{ gap: tokens.verticalScale(tokens.spacing.sm) }}>
          {!isActive && Platform.OS === 'android' && (
            isProductLoading ? (
              <LoadingView />
            ) : product ? (
              <AppButton
                label={waiting ? s.processing : s.buyButton(product.priceString)}
                onPress={handleBuy}
                loading={busy === 'buy'}
                disabled={busy !== null}
                fullWidth
                size="lg"
              />
            ) : (
              <Text style={{ color: colors.muted, textAlign: 'center' }}>{s.unavailable}</Text>
            )
          )}
          {!isActive && Platform.OS !== 'android' && (
            <Text style={{ color: colors.muted, textAlign: 'center' }}>{s.unavailable}</Text>
          )}

          {isPurchased && untilText && (
            <AppButton
              label={s.manage}
              variant="outline"
              fullWidth
              onPress={() => Linking.openURL(PLAY_SUBSCRIPTIONS_URL).catch(() => {})}
            />
          )}

          {!isActive && Platform.OS === 'android' && (
            <AppButton
              label={waiting && busy === 'restore' ? s.processing : s.restore}
              variant="ghost"
              fullWidth
              onPress={handleRestore}
              loading={busy === 'restore'}
              disabled={busy !== null}
            />
          )}
        </View>

        <Text
          style={{
            fontSize: tokens.moderateScale(tokens.typography.fontSize.caption),
            color: colors.muted,
            textAlign: 'center',
            lineHeight: 16,
          }}
        >
          {s.notice}
        </Text>
      </ScrollView>

      <AppModal {...modalProps} />
    </SafeAreaView>
  );
};
