import { assertRealServicesAllowed } from '@/lib/preview/mode';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC_FILES = new Set([
  '/manifest.webmanifest',
  '/offline.html',
  '/offline-workspace.js',
  '/diagnostics.html',
  '/sw.js',
  '/robots.txt',
  '/sitemap.xml',
]);

// Supabase session cookies are named sb-<project-ref>-auth-token, possibly
// chunked as .0/.1. Their mere presence decides whether any auth work is
// needed at all: a signed-out navigation must redirect/render instantly,
// with zero network, however slow the visitor's connection is.
function hasSessionCookie(request: NextRequest) {
  return request.cookies.getAll().some(
    (cookie) => cookie.name.startsWith('sb-') && cookie.name.includes('-auth-token') && cookie.value.length > 0,
  );
}

function isPublicPage(pathname: string) {
  return (
    pathname === '/auth' ||
    pathname.startsWith('/auth/') ||
    PUBLIC_FILES.has(pathname)
  );
}

function copyCookies(from: NextResponse, to: NextResponse) {
  from.cookies.getAll().forEach((cookie) => {
    to.cookies.set(cookie);
  });

  return to;
}

export async function updateSession(request: NextRequest) {
  assertRealServicesAllowed();
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return request.cookies.get(name)?.value;
        },

        set(name: string, value: string, options: CookieOptions) {
          request.cookies.set({ name, value, ...options });

          response = NextResponse.next({
            request: {
              headers: request.headers,
            },
          });

          response.cookies.set({
            name,
            value,
            ...options,
          });
        },

        remove(name: string, options: CookieOptions) {
          request.cookies.set({
            name,
            value: '',
            ...options,
          });

          response = NextResponse.next({
            request: {
              headers: request.headers,
            },
          });

          response.cookies.set({
            name,
            value: '',
            ...options,
          });
        },
      },
    },
  );

  // Fast path (Nigeria access fix): this proxy used to call
  // supabase.auth.getUser() -- a network round-trip to the Auth server --
  // before ANY HTML could return, on every navigation. From Nigeria that
  // hop (plus a US-East function region) stacked enough latency/loss that
  // navigations failed outright while the same app opened fine in the US.
  // The proxy only decides redirects; every API route still verifies the
  // user server-side with getUser(). So: no session cookie = signed out,
  // decide locally. Cookie present = verify the JWT locally with
  // getClaims() (JWKS-cached; falls back internally where needed) and only
  // pay the network refresh when the token is expired/invalid.
  let user: { id: string } | null = null;
  if (hasSessionCookie(request)) {
    try {
      const { data: claims } = await supabase.auth.getClaims();
      const sub = claims?.claims?.sub;
      if (typeof sub === 'string' && sub) user = { id: sub };
    } catch {
      user = null;
    }
    if (!user) {
      const {
        data: { user: refreshedUser },
      } = await supabase.auth.getUser();
      user = refreshedUser ? { id: refreshedUser.id } : null;
    }
  }

  const pathname = request.nextUrl.pathname;
  const isApiRoute = pathname.startsWith('/api/');
  const requiresAuthentication =
    !isApiRoute && !isPublicPage(pathname);

  if (!user && requiresAuthentication) {
    const redirectUrl = request.nextUrl.clone();

    redirectUrl.pathname = '/auth';
    redirectUrl.search = '';

    const originalDestination =
      `${pathname}${request.nextUrl.search}`;

    redirectUrl.searchParams.set(
      'next',
      originalDestination,
    );

    return copyCookies(
      response,
      NextResponse.redirect(redirectUrl),
    );
  }

  if (user && pathname === '/auth') {
    const redirectUrl = request.nextUrl.clone();

    redirectUrl.pathname = '/';
    redirectUrl.search = '';

    return copyCookies(
      response,
      NextResponse.redirect(redirectUrl),
    );
  }

  return response;
}
