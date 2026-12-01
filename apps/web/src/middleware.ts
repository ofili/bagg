import { NextRequest, NextResponse } from 'next/server';

// Customer and staff sessions are deliberately separate. Middleware only
// checks cookie presence; the API validates the opaque session server-side.
const CUSTOMER_PROTECTED_PREFIXES = [
  '/invoices',
  '/recurring-invoices',
  '/engagements',
  '/quotes',
  '/clients',
  '/receipts',
  '/dashboard',
  '/settings',
  '/payments',
  '/profile',
];

const SESSION_ONLY_PREFIXES = ['/onboarding'];
const CUSTOMER_AUTH_ROUTES = ['/login', '/signup'];
const PUBLIC_PREFIXES = ['/i/', '/q/', '/r/'];

const CUSTOMER_SESSION_COOKIE = 'bagg_session';
const STAFF_SESSION_COOKIE = 'bagg_admin_session';

const hasCookie = (request: NextRequest, name: string) =>
  Boolean(request.cookies.get(name)?.value);

const startsWithAny = (pathname: string, prefixes: string[]) =>
  prefixes.some((prefix) => pathname.startsWith(prefix));

function applySecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'SAMEORIGIN');
  response.headers.set(
    'Referrer-Policy',
    'strict-origin-when-cross-origin',
  );
  response.headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=()',
  );
  return response;
}

export function middleware(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const customerAuthenticated = hasCookie(
    request,
    CUSTOMER_SESSION_COOKIE,
  );
  const staffAuthenticated = hasCookie(
    request,
    STAFF_SESSION_COOKIE,
  );

  // Retire the old customer-app route. The destination has its own staff
  // cookie gate and its own layout/session check.
  if (
    pathname === '/control-plane' ||
    pathname.startsWith('/control-plane/')
  ) {
    const suffix = pathname.slice('/control-plane'.length);
    const destination = new URL(
      `/control${suffix || '/analytics'}${request.nextUrl.search}`,
      request.url,
    );

    return applySecurityHeaders(
      NextResponse.redirect(destination, 308),
    );
  }

  // Staff surface: never consult or accept the customer session cookie.
  if (pathname === '/control' || pathname.startsWith('/control/')) {
    const isStaffAuthPage =
      pathname === '/control/login' ||
      pathname === '/control/activate';

    if (!isStaffAuthPage && !staffAuthenticated) {
      const loginUrl = new URL('/control/login', request.url);

      loginUrl.searchParams.set(
        'next',
        pathname + request.nextUrl.search,
      );

      return applySecurityHeaders(
        NextResponse.redirect(loginUrl),
      );
    }

    if (
      pathname === '/control/login' &&
      staffAuthenticated &&
      !searchParams.has('force')
    ) {
      return applySecurityHeaders(
        NextResponse.redirect(
          new URL('/control/analytics', request.url),
        ),
      );
    }

    return applySecurityHeaders(NextResponse.next());
  }

  const isPublic = startsWithAny(pathname, PUBLIC_PREFIXES);

  const isCustomerProtected =
    !isPublic &&
    startsWithAny(pathname, CUSTOMER_PROTECTED_PREFIXES);

  const isCustomerAuth = startsWithAny(
    pathname,
    CUSTOMER_AUTH_ROUTES,
  );

  const isSessionOnly = startsWithAny(
    pathname,
    SESSION_ONLY_PREFIXES,
  );

  if (
    isCustomerAuth &&
    customerAuthenticated &&
    !searchParams.has('expired')
  ) {
    return applySecurityHeaders(
      NextResponse.redirect(
        new URL('/dashboard', request.url),
      ),
    );
  }

  if (isCustomerProtected && !customerAuthenticated) {
    const loginUrl = new URL('/login', request.url);

    loginUrl.searchParams.set(
      'next',
      pathname + request.nextUrl.search,
    );

    return applySecurityHeaders(
      NextResponse.redirect(loginUrl),
    );
  }

  if (isSessionOnly && !customerAuthenticated) {
    return applySecurityHeaders(
      NextResponse.redirect(new URL('/login', request.url)),
    );
  }

  return applySecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$|api/).*)',
  ],
};