import { NextRequest, NextResponse } from 'next/server';
import { SIGN_IN_RETURN_COOKIE } from '@/utils/signInReturn';

const allowedOrigins = [
  'https://web.readest.com',
  'https://tauri.localhost',
  'http://tauri.localhost',
  'http://localhost:3000',
  'http://localhost:3001',
  'tauri://localhost',
];

const corsOptions = {
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

export function middleware(request: NextRequest) {
  const isApi = request.nextUrl.pathname.startsWith('/api/');

  if (isApi) {
    const origin = request.headers.get('origin') ?? '';
    const isAllowedOrigin = allowedOrigins.includes(origin);

    if (request.method === 'OPTIONS') {
      // Echo the requested headers rather than answering `*`: the Fetch spec
      // excludes `Authorization` from wildcard matching in the browser's
      // preflight cache, so a wildcard answer forces a fresh OPTIONS round
      // trip before every authenticated API call despite Max-Age.
      const requestedHeaders = request.headers.get('access-control-request-headers');
      const preflightHeaders = new Headers({
        ...corsOptions,
        'Access-Control-Allow-Headers': requestedHeaders || 'Authorization, Content-Type',
        Vary: 'Origin, Access-Control-Request-Headers',
        ...(isAllowedOrigin && { 'Access-Control-Allow-Origin': origin }),
      });

      return new NextResponse(null, {
        status: 200,
        headers: preflightHeaders,
      });
    }

    const response = NextResponse.next();

    if (isAllowedOrigin) {
      response.headers.set('Access-Control-Allow-Origin', origin);
    }

    Object.entries(corsOptions).forEach(([key, value]) => {
      response.headers.set(key, value);
    });

    return response;
  }

  // Cross-origin isolation enables SharedArrayBuffer, which the Turso WASM
  // thread pool requires (initThreadPool hangs without it). Set on every
  // document response, not just /api/* — `crossOriginIsolated` is a property
  // of the top-level browsing context, determined by the document's headers.
  const response = NextResponse.next();
  const path = request.nextUrl.pathname;
  // The site of an AI app opens /authorize in a popup and waits for it to come
  // back. COOP would cut the popup off from that site for good, as it would at
  // /auth/callback, where a social sign-in on the way returns to /authorize.
  // Neither page needs the isolation.
  const isPopup =
    path === '/authorize' ||
    (path === '/auth/callback' && request.cookies.has(SIGN_IN_RETURN_COOKIE));
  if (!isPopup) response.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (path === '/authorize') {
    // No site may put the page under a button of its own.
    response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
    response.headers.set('X-Frame-Options', 'DENY');
  }
  // Under COEP: require-corp the browser blocks an <img> from another site that
  // sends no Cross-Origin-Resource-Policy header: a picture linked in a Markdown
  // book (#9305), or the /s share landing's cover, which redirects to a
  // cross-origin R2 presigned URL. `credentialless` loads them without cookies
  // and keeps the page cross-origin isolated. A browser that doesn't know the
  // value, such as Safari, would lose the isolation, so it keeps require-corp;
  // /s, which has to show its cover, takes that loss.
  const chromium = /Chrome\/(\d+)/.exec(request.headers.get('user-agent') ?? '');
  const isCredentialless = Number(chromium?.[1]) >= 96 || path === '/s' || path.startsWith('/s/');
  const coep = isCredentialless ? 'credentialless' : 'require-corp';
  response.headers.set('Cross-Origin-Embedder-Policy', coep);
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.json).*)'],
};
