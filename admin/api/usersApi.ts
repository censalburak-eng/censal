import { createClient } from '@/lib/client';
import { queryAdminProfiles } from './adminProfiles';

export type AdminUser = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  is_banned: boolean;
  banned_at?: string | null;
  banned_reason?: string | null;
  role: string;
  city_id: string | null;
  avatar_url: string | null;
  created_at: string;
  /** Mavi tik. null: veritabanında henüz sütun yok (05_mavi_tik.sql uygulanmamış) */
  is_verified: boolean | null;
  /** 'admin' (panelden) | 'satin_alim' (uygulamadan satın aldı) | null */
  verified_source: string | null;
  /** Satın alınan tikin bitişi (tek seferlikte null) */
  verified_until: string | null;
  subscription_id: string | null;
  subscription_plan: string | null;
  subscription_status: string | null;
  subscription_expires_at: string | null;
  subscription_source: string | null;
};

export const USERS_PAGE_SIZE = 100;

// PostgREST .or() filtresini bozan karakterleri (virgül, parantez) aramadan çıkarır
function searchFilter(search?: string): string | null {
  const term = (search ?? '').replace(/[,()]/g, ' ').trim();
  if (!term) return null;
  return `first_name.ilike.%${term}%,last_name.ilike.%${term}%,phone.ilike.%${term}%`;
}

export const usersApi = {
  // offset'ten başlayarak en fazla pageSize kullanıcı (en yeni kayıt önce)
  async getUsers(search?: string, offset = 0, pageSize = USERS_PAGE_SIZE): Promise<AdminUser[]> {
    const supabase = createClient();
    const filter = searchFilter(search);

    const { data: profiles, error: profilesErr } = await queryAdminProfiles((table) => {
      let query = supabase
        .from(table)
        .select('id, first_name, last_name, phone, is_banned, banned_at, banned_reason, role, city_id, avatar_url, created_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1);

      if (filter) query = query.or(filter);
      return query;
    });
    if (profilesErr) throw profilesErr;
    if (!profiles || profiles.length === 0) return [];

    // Query subscriptions only for the returned users (Eliminates full table scan of subscriptions)
    const userIds = profiles.map((p) => p.id);
    const [{ data: subs }, verifiedRes, sourceRes] = await Promise.all([
      supabase
        .from('subscriptions')
        .select('id, user_id, plan, status, expires_at, source, created_at')
        .in('user_id', userIds)
        .order('created_at', { ascending: false }),
      // Mavi tik ayrı sorguda: sütun henüz yoksa liste yine yüklensin
      supabase.from('profiles').select('id, is_verified').in('id', userIds),
      // Tikin kaynağı (panel / satın alma): 07 uygulanmamışsa hata verir, yok sayılır
      supabase.rpc('admin_mavi_tik_kaynaklari'),
    ]);
    const sourceMap = new Map<string, { verified_source: string | null; verified_until: string | null }>(
      sourceRes.error
        ? []
        : ((sourceRes.data ?? []) as { id: string; verified_source: string | null; verified_until: string | null }[]).map(
            (r) => [r.id, { verified_source: r.verified_source, verified_until: r.verified_until }]
          )
    );
    const verifiedMap: Map<string, boolean> | null = verifiedRes.error
      ? null
      : new Map(
          ((verifiedRes.data ?? []) as { id: string; is_verified: boolean | null }[]).map((r) => [
            r.id,
            r.is_verified === true,
          ])
        );

    const subsByUser: Record<string, { id: string; plan: string; status: string; expires_at: string; source: string }> = {};
    (subs || []).forEach((sub) => {
      if (!subsByUser[sub.user_id]) {
        subsByUser[sub.user_id] = sub;
      }
    });

    return profiles.map((p) => {
      const sub = subsByUser[p.id];
      return {
        id: p.id,
        first_name: p.first_name,
        last_name: p.last_name,
        phone: p.phone,
        is_banned: Boolean(p.is_banned),
        banned_at: p.banned_at,
        banned_reason: p.banned_reason,
        role: p.role || 'user',
        city_id: p.city_id,
        avatar_url: p.avatar_url,
        created_at: p.created_at,
        is_verified: verifiedMap ? verifiedMap.get(p.id) ?? false : null,
        verified_source: sourceMap.get(p.id)?.verified_source ?? null,
        verified_until: sourceMap.get(p.id)?.verified_until ?? null,
        subscription_id: sub ? sub.id : null,
        subscription_plan: sub ? sub.plan : null,
        subscription_status: sub ? sub.status : null,
        subscription_expires_at: sub ? sub.expires_at : null,
        subscription_source: sub ? sub.source : null,
      };
    });
  },

  // Toplam kullanıcı sayısı: satır indirmeden sadece sayım (head: true)
  async getUserCount(search?: string): Promise<number> {
    const supabase = createClient();
    const filter = searchFilter(search);
    const { count, error } = await queryAdminProfiles((table) => {
      let query = supabase.from(table).select('id', { count: 'exact', head: true });
      if (filter) query = query.or(filter);
      return query;
    });
    if (error) throw error;
    return count ?? 0;
  },

  async toggleBan(userId: string, isBanned: boolean, reason?: string): Promise<void> {
    const supabase = createClient();
    const updatePayload: Record<string, unknown> = {
      is_banned: isBanned,
    };
    if (isBanned) {
      updatePayload.banned_at = new Date().toISOString();
      updatePayload.banned_reason = reason || 'Topluluk kurallarını ihlal';
    } else {
      updatePayload.banned_at = null;
      updatePayload.banned_reason = null;
    }

    const { error } = await supabase
      .from('profiles')
      .update(updatePayload)
      .eq('id', userId);

    const { data: { user } } = await supabase.auth.getUser();

    await supabase.from('admin_logs').insert({
      admin_id: user?.id ?? null,
      action: isBanned ? 'USER_BAN' : 'USER_UNBAN',
      target_type: 'profiles',
      target_id: userId,
      details: {
        is_banned: isBanned,
        reason: isBanned ? (reason || 'Topluluk kurallarını ihlal') : 'Yasak kaldırıldı',
      },
    });

    if (error) throw error;
  },

  // Mavi tik ver / kaldır. Veritabanı tetikleyicisi admin olmayanın değişikliğini sessizce geri alır;
  // bu yüzden dönen değer kontrol edilir.
  async setVerified(userId: string, verified: boolean): Promise<void> {
    const supabase = createClient();
    const { data, error } = await supabase
      .from('profiles')
      .update({ is_verified: verified })
      .eq('id', userId)
      .select('id, is_verified')
      .maybeSingle();

    if (error) throw new Error('Kaydedilemedi, bağlantıyı kontrol edip tekrar deneyin.');
    if (!data || (data as { is_verified?: boolean }).is_verified !== verified) {
      throw new Error('Yetki yok. Çıkış yapıp tekrar giriş yapın.');
    }

    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from('admin_logs').insert({
      admin_id: user?.id ?? null,
      action: verified ? 'VERIFIED_GRANT' : 'VERIFIED_REVOKE',
      target_type: 'profiles',
      target_id: userId,
      details: { is_verified: verified },
    });
  },

  async grantSubscription(userId: string, plan: 'monthly' | 'yearly', durationDays = 30): Promise<void> {
    const supabase = createClient();

    const { data: existingSubs, error: readErr } = await supabase
      .from('subscriptions')
      .select('id, source, expires_at')
      .eq('user_id', userId);

    // Okuma başarısızsa mükerrer satır eklememek için işlemi durdur
    if (readErr) throw readErr;

    // Süre, kullanıcının en geç biten aktif aboneliğinin üzerine eklenir (mevcut süre kısalmaz)
    const now = new Date();
    const latestActiveExpiry = (existingSubs || [])
      .map((s) => new Date(s.expires_at))
      .filter((d) => d > now)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    const expiresAt = new Date(latestActiveExpiry ?? now);
    expiresAt.setDate(expiresAt.getDate() + durationDays);

    // Mağaza (google/apple/revenuecat) kaynaklı satırlara dokunulmaz; yalnızca manuel satır güncellenir veya yenisi eklenir
    const manualSub = (existingSubs || []).find((s) => s.source === 'manual');

    let subErr;
    if (manualSub) {
      const res = await supabase
        .from('subscriptions')
        .update({
          plan,
          status: 'active',
          expires_at: expiresAt.toISOString(),
        })
        .eq('id', manualSub.id);
      subErr = res.error;
    } else {
      const res = await supabase.from('subscriptions').insert({
        user_id: userId,
        plan,
        source: 'manual',
        status: 'active',
        expires_at: expiresAt.toISOString(),
      });
      subErr = res.error;
    }
    if (subErr) throw subErr;

    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from('admin_logs').insert({
      admin_id: user?.id ?? null,
      action: 'SUBSCRIPTION_GRANT',
      target_type: 'profiles',
      target_id: userId,
      details: {
        plan,
        duration_days: durationDays,
        expires_at: expiresAt.toISOString(),
        source: 'manual',
      },
    });
  },

  async extendSubscription(subscriptionId: string, additionalDays: number): Promise<void> {
    const supabase = createClient();
    const { data: current, error: getErr } = await supabase
      .from('subscriptions')
      .select('user_id, expires_at, plan')
      .eq('id', subscriptionId)
      .single();

    if (getErr) throw getErr;

    const baseDate = current?.expires_at && new Date(current.expires_at) > new Date()
      ? new Date(current.expires_at)
      : new Date();

    baseDate.setDate(baseDate.getDate() + additionalDays);

    const { error: updateErr } = await supabase
      .from('subscriptions')
      .update({ expires_at: baseDate.toISOString(), status: 'active' })
      .eq('id', subscriptionId);

    if (updateErr) throw updateErr;

    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from('admin_logs').insert({
      admin_id: user?.id ?? null,
      action: 'SUBSCRIPTION_EXTEND',
      target_type: 'profiles',
      target_id: current?.user_id ?? subscriptionId,
      details: {
        additional_days: additionalDays,
        new_expires_at: baseDate.toISOString(),
        subscription_id: subscriptionId,
      },
    });
  },

  async addAdmin(userId: string, role = 'admin'): Promise<void> {
    const supabase = createClient();

    // 1. admins tablosuna ekle
    const { error: adminErr } = await supabase.from('admins').upsert({
      user_id: userId,
      role,
    });
    if (adminErr) throw adminErr;

    // 2. profiles tablosunda rolü admin yap
    await supabase.from('profiles').update({ role: 'admin' }).eq('id', userId);

    // 3. Log kaydı
    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from('admin_logs').insert({
      admin_id: user?.id ?? null,
      action: 'ADMIN_ROLE_GRANT',
      target_type: 'profiles',
      target_id: userId,
      details: { role },
    });
  },

  async removeAdmin(userId: string): Promise<void> {
    const supabase = createClient();

    // 1. admins tablosundan sil
    const { error: adminErr } = await supabase.from('admins').delete().eq('user_id', userId);
    if (adminErr) throw adminErr;

    // 2. profiles tablosunda rolü user yap
    await supabase.from('profiles').update({ role: 'user' }).eq('id', userId);

    // 3. Log kaydı
    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from('admin_logs').insert({
      admin_id: user?.id ?? null,
      action: 'ADMIN_ROLE_REVOKE',
      target_type: 'profiles',
      target_id: userId,
      details: { revoked: true },
    });
  },

  async getAdmins(): Promise<{
    user_id: string;
    role: string;
    created_at: string | null;
    first_name?: string | null;
    last_name?: string | null;
    phone?: string | null;
  }[]> {
    const supabase = createClient();
    const { data: admins, error } = await supabase
      .from('admins')
      .select('user_id, role, created_at')
      .order('created_at', { ascending: false });
    if (error) throw error;
    if (!admins || admins.length === 0) return [];

    const userIds = admins.map((a) => a.user_id);
    const { data: profiles } = await queryAdminProfiles((table) =>
      supabase.from(table).select('id, first_name, last_name, phone').in('id', userIds)
    );

    const profilesMap = new Map((profiles || []).map((p) => [p.id, p]));
    return admins.map((a) => {
      const p = profilesMap.get(a.user_id);
      return {
        ...a,
        first_name: p?.first_name ?? null,
        last_name: p?.last_name ?? null,
        phone: p?.phone ?? null,
      };
    });
  },
};
