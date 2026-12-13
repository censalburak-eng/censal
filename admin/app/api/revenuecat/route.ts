import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

/**
 * RevenueCat webhook'u (ücretli mavi tik).
 * Giriş istemez (proxy.ts bu yolu dışarıda bırakır). Yetki kontrolü veritabanında:
 * Authorization başlığı public.mavi_tik_webhook RPC'sine aynen iletilir, RPC kayıtlı
 * özetle karşılaştırır; yanlışsa hiçbir şey değiştirmez.
 * POST her istekte çalışır (önbelleğe alınmaz).
 */

export async function POST(request: Request) {
  const auth = request.headers.get("authorization");
  if (!auth) {
    return NextResponse.json({ error: "yetkisiz" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "gecersiz_govde" }, { status: 400 });
  }

  const event = (body as { event?: unknown } | null)?.event;
  if (!event || typeof event !== "object") {
    return NextResponse.json({ error: "olay_yok" }, { status: 400 });
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );

  const { data, error } = await supabase.rpc("mavi_tik_webhook", {
    p_auth: auth,
    p_event: event,
  });

  if (error) {
    console.error("[revenuecat] RPC hatası:", error.message);
    // 500: RevenueCat olayı daha sonra yeniden dener
    return NextResponse.json({ error: "sunucu_hatasi" }, { status: 500 });
  }

  if (data === "yetkisiz") {
    return NextResponse.json({ error: "yetkisiz" }, { status: 401 });
  }

  return NextResponse.json({ ok: true, sonuc: data });
}
