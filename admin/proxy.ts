import { type NextRequest } from 'next/server'
import { updateSession } from './lib/proxy'

export async function proxy(request: NextRequest) {
  return await updateSession(request)
}

export default proxy

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - statik görsel ve font uzantıları
     * - api/revenuecat (RevenueCat webhook'u: oturumsuz gelir, yetkiyi RPC kontrol eder)
     */
    '/((?!_next/static|_next/image|favicon.ico|api/revenuecat|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
