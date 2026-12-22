import type { ClientOptions } from '@tauri-apps/plugin-http';

/**
 * Per-server choice to accept self-signed or mismatched TLS certificates on
 * native requests (KOSync, BookOrbit, OPDS, Audiobookshelf). It is on unless
 * the user turns it off, as every server was before the option existed, so an
 * upgrade doesn't cut off a working self-hosted setup.
 */
export interface SelfSignedCertOption {
  allowSelfSignedCert?: boolean;
}

export const allowsSelfSignedCert = (server: SelfSignedCertOption): boolean =>
  server.allowSelfSignedCert !== false;

/**
 * Whether a request to `url` may accept a self-signed certificate under the
 * choice of the server or catalog at `owner.url`. The choice covers that
 * origin only, like its credentials: a link its content points at on another
 * origin is verified. Without an owner URL (a feed opened without a saved
 * catalog) the default applies to every origin.
 */
export const allowsSelfSignedCertAt = (
  owner: SelfSignedCertOption & { url?: string },
  url: string,
): boolean => {
  if (!allowsSelfSignedCert(owner)) return false;
  if (!owner.url) return true;
  try {
    return new URL(url, owner.url).origin === new URL(owner.url).origin;
  } catch {
    return false;
  }
};

/** Tauri HTTP plugin options for a request to a server with this choice. */
export const tlsFetchOptions = (allowSelfSigned: boolean) =>
  allowSelfSigned ? { danger: { acceptInvalidCerts: true, acceptInvalidHostnames: true } } : {};

type TlsAwareFetch = (url: string, init: RequestInit & ClientOptions) => Promise<Response>;

const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];
// All that another server needs. Anything else can be a secret: a custom header
// the user set for the first one, or the key KOSync signs in with.
const SHARED_HEADERS = ['accept', 'content-type', 'if-range', 'origin', 'range', 'user-agent'];

/** The headers a request keeps when it is redirected to another origin. */
const redirectedHeaders = (headers: HeadersInit | undefined, from: URL, to: URL) => {
  // The same server on its https address, which can be on another port.
  const isHttpsUpgrade =
    from.protocol === 'http:' && to.protocol === 'https:' && from.hostname === to.hostname;
  return Object.fromEntries(
    [...new Headers(headers)].filter(([name]) =>
      isHttpsUpgrade ? !CREDENTIAL_HEADERS.includes(name) : SHARED_HEADERS.includes(name),
    ),
  );
};

/**
 * Fetches `url` under a server's certificate choice. Redirects are followed
 * here hop by hop, because the HTTP client would send a server's custom headers
 * to any host it is redirected to. From the first hop to another origin on, the
 * certificate is verified, as an accepted self-signed one covers the request's
 * own origin only.
 */
export const tlsFetch = async (
  fetch: TlsAwareFetch,
  url: string,
  init: RequestInit,
  allowSelfSigned: boolean,
): Promise<Response> => {
  let relaxed = allowSelfSigned;
  let request = init;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, { ...request, ...tlsFetchOptions(relaxed), maxRedirections: 0 });
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    const location = res.headers.get('Location');
    if (!location) return res;
    await res.body?.cancel();
    const from = new URL(url);
    const to = new URL(location, from);
    // As the HTTP client does: a 303 makes anything but HEAD a GET, a 301 or
    // 302 only a POST. A KOSync PUT sent as a GET gets a 404 (#8888).
    if (
      res.status === 303 ? request.method !== 'HEAD' : res.status < 307 && request.method === 'POST'
    ) {
      request = { ...request, method: 'GET', body: undefined };
    }
    if (to.origin !== from.origin) {
      relaxed = false;
      request = { ...request, headers: redirectedHeaders(request.headers, from, to) };
    }
    url = to.href;
  }
  throw new Error('Too many redirects');
};
