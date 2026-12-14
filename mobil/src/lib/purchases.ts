import { Platform } from 'react-native';
import Purchases, {
  CustomerInfo,
  LOG_LEVEL,
  PurchasesError,
  PurchasesOfferings,
  PurchasesPackage,
  PurchasesStoreProduct,
  PURCHASES_ERROR_CODE,
} from 'react-native-purchases';
import RevenueCatUI, { PAYWALL_RESULT } from 'react-native-purchases-ui';

const apikey =
  Platform.OS === 'android'
    ? (process.env.EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY ?? 'goog_gbaBpiRDunQgkorRaDyYoCYOvrg')
    : Platform.OS === 'ios'
    ? (process.env.EXPO_PUBLIC_REVENUECAT_APPLE_API_KEY ?? '')
    : '';

// RevenueCat Configuration
export const REVENUECAT_CONFIG = {
  apiKey: apikey,
  entitlementId: 'censal_pro',
  products: {
    pin24h: 'censal_pin_24h',
    yearly: 'censal_premium_yearly',
    monthly: 'censal_premium_monthly',
  },
} as const;

let isConfigured = false;
let initPromise: Promise<void> | null = null;

export const ensureRevenueCatConfigured = async (): Promise<boolean> => {
  if (Platform.OS !== 'android' || !REVENUECAT_CONFIG.apiKey) return false;
  if (isConfigured) return true;
  if (initPromise) {
    await initPromise;
    return isConfigured;
  }
  return false;
};

/**
 * Initializes the RevenueCat Purchases SDK.
 * Should be called once during app startup (e.g. in _layout.tsx).
 * Android Google Play Billing is supported; iOS uses admin-approved requests.
 */
export const initializeRevenueCat = async (userId?: string): Promise<void> => {
  // Sadece Android platformunda RevenueCat (Google Play Billing) başlatılır
  if (Platform.OS !== 'android' || !REVENUECAT_CONFIG.apiKey) {
    return;
  }

  if (isConfigured) {
    if (userId) {
      await identifyRevenueCatUser(userId);
    }
    return;
  }

  // Giriş yapılmadan SDK başlatılmaz: anonim RevenueCat kullanıcısı oluşursa telefondaki
  // Google alımları ona taşınabiliyor (tik / abonelik gerçek hesaptan kopuyor).
  if (!userId && !initPromise) {
    return;
  }

  if (initPromise) {
    await initPromise;
    if (userId) {
      await identifyRevenueCatUser(userId);
    }
    return;
  }

  initPromise = (async () => {
    try {
      if (__DEV__) {
        await Purchases.setLogLevel(LOG_LEVEL.DEBUG);
      } else {
        await Purchases.setLogLevel(LOG_LEVEL.INFO);
      }

      Purchases.configure({
        apiKey: REVENUECAT_CONFIG.apiKey,
        appUserID: userId ?? null,
      });

      isConfigured = true;
      console.info('[RevenueCat] SDK successfully initialized with user:', userId ?? 'anonymous');
    } catch (error) {
      console.error('[RevenueCat] Initialization failed:', error);
    } finally {
      initPromise = null;
    }
  })();

  await initPromise;
};

/**
 * Associates purchases with your app's user ID (e.g. Supabase user UUID).
 */
let identifyPromise: Promise<CustomerInfo | null> | null = null;

export const identifyRevenueCatUser = async (userId: string): Promise<CustomerInfo | null> => {
  if (Platform.OS === 'web' || !isConfigured) return null;

  const p = (async () => {
    try {
      const { customerInfo } = await Purchases.logIn(userId);
      return customerInfo;
    } catch (error) {
      console.error('[RevenueCat] Error identifying user:', error);
      return null;
    }
  })();
  identifyPromise = p;
  try {
    return await p;
  } finally {
    if (identifyPromise === p) identifyPromise = null;
  }
};

// Başlatma ya da hesap değişimi (logIn) sürüyorsa bitmesini bekle: alım / geri yükleme /
// müşteri bilgisi yanlış (önceki) kullanıcıya gitmesin.
const waitForIdentity = async (): Promise<void> => {
  if (initPromise) await initPromise;
  if (identifyPromise) await identifyPromise;
};

/**
 * SDK'yı bu kullanıcı için hazırlar: başlatılmadıysa bu kullanıcıyla başlatır, başka bir
 * kullanıcıdaysa bu kullanıcıya geçirir. Ekranlar mağaza verisini çekmeden önce çağırır
 * (alt bileşenlerin effect'leri _layout'taki başlatmadan önce çalışabiliyor).
 */
export const prepareRevenueCatForUser = async (userId: string): Promise<void> => {
  if (Platform.OS !== 'android' || !REVENUECAT_CONFIG.apiKey) return;
  if (!isConfigured) {
    await initializeRevenueCat(userId);
    return;
  }
  await waitForIdentity();
  try {
    if ((await Purchases.getAppUserID()) !== userId) {
      await identifyRevenueCatUser(userId);
    }
  } catch (error) {
    console.error('[RevenueCat] Error preparing user:', error);
  }
};

/**
 * Çıkışta RevenueCat kimliği bilerek anonime çevrilmez (Purchases.logOut çağrılmaz).
 * logOut anonim bir kullanıcı oluşturuyor ve SDK telefondaki Google alımlarını ona
 * taşıyabiliyordu; bu da satın alınmış tiki / aboneliği gerçek hesaptan koparıyordu.
 * Bir sonraki girişte Purchases.logIn(yeni kullanıcı) kimliği zaten değiştirir; arada
 * satın alma ekranları giriş gerektirdiği için kimse eski kimlikle alım yapamaz.
 */
export const logoutRevenueCatUser = async (): Promise<CustomerInfo | null> => {
  return null;
};

/**
 * Satın alma / geri yükleme hatasını ekranda doğru mesajı göstermek için sınıflandırır.
 * - already_owned: Bu Google hesabı ürüne zaten sahip (Google "zaten satın alındı" dedi)
 * - other_account: Alım başka bir Censal hesabına bağlı (RevenueCat "ilk alan hesapta kalsın")
 * - pending: Ödeme onay bekliyor (ör. yavaş kart)
 */
export type PurchaseErrorKind = 'already_owned' | 'other_account' | 'pending' | 'other';

export const getPurchaseErrorKind = (error: PurchasesError | null | undefined): PurchaseErrorKind | null => {
  if (!error) return null;
  switch (error.code) {
    case PURCHASES_ERROR_CODE.PRODUCT_ALREADY_PURCHASED_ERROR:
      return 'already_owned';
    case PURCHASES_ERROR_CODE.RECEIPT_ALREADY_IN_USE_ERROR:
    case PURCHASES_ERROR_CODE.RECEIPT_IN_USE_BY_OTHER_SUBSCRIBER_ERROR:
      return 'other_account';
    case PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR:
      return 'pending';
    default:
      return 'other';
  }
};

/**
 * Checks whether the customer currently has the active `censal_pro` entitlement.
 */
export const hasCensalProEntitlement = (customerInfo: CustomerInfo | null | undefined): boolean => {
  if (!customerInfo) return false;
  const entitlement = customerInfo.entitlements.active[REVENUECAT_CONFIG.entitlementId];
  return entitlement !== undefined && entitlement.isActive;
};

/**
 * Mavi tik satın alımı (tek seferlik ürün, abonelik ya da `mavi_tik` yetkisi) CustomerInfo'da var mı?
 * Geri yüklemede "bulunamadı" ile "işleniyor" mesajını ayırmak için kullanılır.
 */
export const hasBlueTickPurchase = (customerInfo: CustomerInfo | null | undefined): boolean => {
  if (!customerInfo) return false;
  if (customerInfo.entitlements.active['mavi_tik']?.isActive) return true;
  const ids: string[] = [...BLUE_TICK_PRODUCT_IDS.oneTime, ...BLUE_TICK_PRODUCT_IDS.subscriptions];
  const matches = (productId: string) => ids.some((id) => productId === id || productId.startsWith(`${id}:`));
  if (customerInfo.nonSubscriptionTransactions.some((tx) => matches(tx.productIdentifier))) return true;
  return customerInfo.activeSubscriptions.some(matches);
};

/**
 * Fetches the latest CustomerInfo from RevenueCat.
 */
export const getCustomerInfo = async (): Promise<CustomerInfo | null> => {
  if (Platform.OS === 'web') return null;
  await waitForIdentity();
  if (!isConfigured) return null;

  try {
    return await Purchases.getCustomerInfo();
  } catch (error) {
    console.error('[RevenueCat] Failed to fetch customer info:', error);
    return null;
  }
};

/**
 * Fetches current offerings and packages configured in RevenueCat dashboard.
 */
export const getOfferings = async (): Promise<PurchasesOfferings | null> => {
  if (Platform.OS === 'web') return null;
  await ensureRevenueCatConfigured();
  if (!isConfigured) return null;

  try {
    return await Purchases.getOfferings();
  } catch (error) {
    console.error('[RevenueCat] Failed to fetch offerings:', error);
    return null;
  }
};

/**
 * Fetches subscription products directly from Google Play / Store.
 */
export const getSubscriptionStoreProducts = async (): Promise<{
  monthlyProduct: PurchasesStoreProduct | null;
  yearlyProduct: PurchasesStoreProduct | null;
}> => {
  if (Platform.OS === 'web') return { monthlyProduct: null, yearlyProduct: null };
  await ensureRevenueCatConfigured();
  if (!isConfigured) return { monthlyProduct: null, yearlyProduct: null };

  try {
    const products = await Purchases.getProducts([
      'censal_premium_monthly',
      'monthly',
      'censal_monthly',
      'censal_premium_yearly',
      'yearly',
      'censal_yearly',
    ]);

    const monthlyProduct =
      products.find(
        (p) =>
          p.identifier === 'censal_premium_monthly' ||
          p.identifier === 'monthly' ||
          p.identifier.toLowerCase().includes('monthly')
      ) ?? null;

    const yearlyProduct =
      products.find(
        (p) =>
          p.identifier === 'censal_premium_yearly' ||
          p.identifier === 'yearly' ||
          p.identifier.toLowerCase().includes('yearly') ||
          p.identifier.toLowerCase().includes('annual')
      ) ?? null;

    return { monthlyProduct, yearlyProduct };
  } catch (error) {
    console.warn('[RevenueCat] Failed to fetch subscription products from Google Play:', error);
    return { monthlyProduct: null, yearlyProduct: null };
  }
};

/**
 * Fetches the 24h Pinned Listing product directly from Google Play / Store.
 */
export const getPinStoreProduct = async (): Promise<PurchasesStoreProduct | null> => {
  if (Platform.OS === 'web') return null;
  await ensureRevenueCatConfigured();
  if (!isConfigured) return null;

  try {
    const products = await Purchases.getProducts([
      REVENUECAT_CONFIG.products.pin24h,
      'censal_pin_24h',
      'pin_24h',
    ]);
    if (products && products.length > 0) {
      return products[0];
    }
    return null;
  } catch (error) {
    console.warn('[RevenueCat] Failed to fetch pin product from Google Play:', error);
    return null;
  }
};

/**
 * Ücretli mavi tik ürünü. Müşteri aylık abonelik ya da tek seferlik ürün açabilir:
 * önce abonelik kimliklerine, yoksa tek seferlik ürüne bakılır. Tik sunucuda
 * (RevenueCat webhook -> mavi_tik_webhook RPC) açılır; uygulama sadece satın alır.
 */
export const BLUE_TICK_PRODUCT_IDS = {
  subscriptions: ['censal_mavi_tik_aylik', 'censal_mavi_tik_yillik'],
  oneTime: ['censal_mavi_tik'],
} as const;

export const getBlueTickStoreProduct = async (): Promise<PurchasesStoreProduct | null> => {
  if (Platform.OS === 'web') return null;
  await ensureRevenueCatConfigured();
  if (!isConfigured) return null;

  try {
    const subs = await Purchases.getProducts(
      [...BLUE_TICK_PRODUCT_IDS.subscriptions],
      Purchases.PRODUCT_CATEGORY.SUBSCRIPTION
    );
    // Abonelikte kimlik "urun:temel_plan" biçiminde gelebilir
    for (const id of BLUE_TICK_PRODUCT_IDS.subscriptions) {
      const found = subs.find((p) => p.identifier === id || p.identifier.startsWith(`${id}:`));
      if (found) return found;
    }
    const oneTime = await Purchases.getProducts(
      [...BLUE_TICK_PRODUCT_IDS.oneTime],
      Purchases.PRODUCT_CATEGORY.NON_SUBSCRIPTION
    );
    return oneTime[0] ?? null;
  } catch (error) {
    console.warn('[RevenueCat] Failed to fetch blue tick product:', error);
    return null;
  }
};

/**
 * Purchases a store product directly (e.g. non-subscription 24h pin product).
 */
export const purchaseStoreProduct = async (
  product: PurchasesStoreProduct
): Promise<{ customerInfo: CustomerInfo | null; userCancelled: boolean; error?: PurchasesError }> => {
  if (Platform.OS !== 'web') await waitForIdentity();
  if (Platform.OS === 'web' || !isConfigured) {
    return { customerInfo: null, userCancelled: false };
  }

  try {
    const { customerInfo } = await Purchases.purchaseStoreProduct(product);
    return { customerInfo, userCancelled: false };
  } catch (error: unknown) {
    const purchasesError = error as PurchasesError;
    if (purchasesError?.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) {
      return { customerInfo: null, userCancelled: true };
    }
    console.error('[RevenueCat] Purchase store product failed:', purchasesError);
    return { customerInfo: null, userCancelled: false, error: purchasesError };
  }
};

/**
 * Purchases a RevenueCat package (Monthly, Yearly, or Lifetime).
 * Handles user cancellations gracefully.
 */
export const purchasePackage = async (
  pkg: PurchasesPackage
): Promise<{ customerInfo: CustomerInfo | null; userCancelled: boolean; error?: PurchasesError }> => {
  if (Platform.OS !== 'web') await waitForIdentity();
  if (Platform.OS === 'web' || !isConfigured) {
    return { customerInfo: null, userCancelled: false };
  }

  try {
    const { customerInfo } = await Purchases.purchasePackage(pkg);
    return { customerInfo, userCancelled: false };
  } catch (error: unknown) {
    const purchasesError = error as PurchasesError;
    if (purchasesError?.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) {
      return { customerInfo: null, userCancelled: true };
    }
    console.error('[RevenueCat] Purchase failed:', purchasesError);
    return { customerInfo: null, userCancelled: false, error: purchasesError };
  }
};

/**
 * Restores previous purchases made by this user/Apple ID/Google Account.
 */
export const restorePurchases = async (): Promise<{
  customerInfo: CustomerInfo | null;
  hasCensalPro: boolean;
  error?: PurchasesError;
}> => {
  if (Platform.OS !== 'web') await waitForIdentity();
  if (Platform.OS === 'web' || !isConfigured) {
    return { customerInfo: null, hasCensalPro: false };
  }

  try {
    const customerInfo = await Purchases.restorePurchases();
    const hasCensalPro = hasCensalProEntitlement(customerInfo);
    return { customerInfo, hasCensalPro };
  } catch (error: unknown) {
    const purchasesError = error as PurchasesError;
    console.error('[RevenueCat] Restore failed:', purchasesError);
    return { customerInfo: null, hasCensalPro: false, error: purchasesError };
  }
};

/**
 * Displays the native RevenueCat Paywall modally.
 */
export const presentRevenueCatPaywall = async (): Promise<PAYWALL_RESULT> => {
  if (Platform.OS === 'web') return PAYWALL_RESULT.NOT_PRESENTED;

  try {
    return await RevenueCatUI.presentPaywall();
  } catch (error) {
    console.error('[RevenueCatUI] Failed to present paywall:', error);
    return PAYWALL_RESULT.ERROR;
  }
};

/**
 * Presents the RevenueCat Paywall only if the user does NOT have `censal_pro`.
 */
export const presentPaywallIfNeeded = async (): Promise<PAYWALL_RESULT> => {
  if (Platform.OS === 'web') return PAYWALL_RESULT.NOT_PRESENTED;

  try {
    return await RevenueCatUI.presentPaywallIfNeeded({
      requiredEntitlementIdentifier: REVENUECAT_CONFIG.entitlementId,
    });
  } catch (error) {
    console.error('[RevenueCatUI] Failed to present paywall if needed:', error);
    return PAYWALL_RESULT.ERROR;
  }
};

/**
 * Opens RevenueCat Customer Center for users to manage, cancel, or switch subscriptions.
 */
export const presentCustomerCenter = async (): Promise<void> => {
  if (Platform.OS === 'web') return;

  try {
    await RevenueCatUI.presentCustomerCenter();
  } catch (error) {
    console.error('[RevenueCatUI] Failed to present customer center:', error);
  }
};
