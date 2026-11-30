import { md5 } from 'js-md5';
import {
  getAPIBaseUrl,
  getNodeAPIBaseUrl,
  isTauriAppPlatform,
  isWebAppPlatform,
} from '@/services/environment';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import {
  CustomHeaders,
  normalizeCustomHeaders,
  serializeCustomHeaders,
} from '@/utils/customHeaders';
import { tlsFetch } from '@/utils/tls';

const OPDS_PROXY_URL = `${getAPIBaseUrl()}/opds/proxy`;
const NODE_OPDS_PROXY_URL = `${getNodeAPIBaseUrl()}/opds/proxy`;
/**
 * Extract username and password from URL credentials
 */
const extractCredentialsFromURL = (
  url: string,
): { url: string; username?: string; password?: string } => {
  try {
    const urlObj = new URL(url);
    const username = decodeURIComponent(urlObj.username) || undefined;
    const password = decodeURIComponent(urlObj.password) || undefined;

    if (username || password) {
      urlObj.username = '';
      urlObj.password = '';
      return {
        url: urlObj.toString(),
        username,
        password,
      };
    }
    return { url: urlObj.href };
  } catch (e) {
    console.warn('Failed to parse URL:', e);
  }

  return { url };
};

export const needsProxy = (url: string): boolean => {
  return isWebAppPlatform() && url.startsWith('http');
};

const browserForbiddenHeaders = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'via',
]);
const browserMethodOverrideHeaders = new Set([
  'x-http-method',
  'x-http-method-override',
  'x-method-override',
]);
const cannotSendBrowserHeader = (name: string, value: string) => {
  const header = name.toLowerCase();
  return (
    browserForbiddenHeaders.has(header) ||
    header.startsWith('proxy-') ||
    header.startsWith('sec-') ||
    (browserMethodOverrideHeaders.has(header) &&
      value.split(',').some((method) => /^(connect|trace|track)$/i.test(method.trim())))
  );
};

export const getOPDSDirectFetchOptions = (
  url: string,
  customHeaders: CustomHeaders = {},
): Pick<RequestInit, 'mode' | 'credentials' | 'cache'> | undefined => {
  if (!needsProxy(url) || typeof window === 'undefined') return;
  try {
    const target = new URL(url);
    if (
      target.origin === window.location.origin &&
      !target.username &&
      !target.password &&
      !Object.entries(normalizeCustomHeaders(customHeaders)).some(([name, value]) =>
        cannotSendBrowserHeader(name, value),
      )
    ) {
      return { mode: 'same-origin', credentials: 'omit', cache: 'no-store' };
    }
  } catch {}
  return undefined;
};

type OPDSCredentials = {
  username?: string;
  password?: string;
  customHeaders?: CustomHeaders;
};

export const scopeOPDSCredentials = (
  url: string,
  catalogUrl: string | undefined,
  credentials: OPDSCredentials,
): OPDSCredentials => {
  if (!isWebAppPlatform()) return credentials;
  try {
    return catalogUrl && new URL(catalogUrl).origin === new URL(url).origin ? credentials : {};
  } catch {
    return {};
  }
};

const isOnHost = (url: string, domain: string): boolean => {
  try {
    const { hostname } = new URL(url);
    return hostname === domain || hostname.endsWith(`.${domain}`);
  } catch {
    return false;
  }
};

/**
 * standardebooks.org answers web.readest.com's proxy with 403, but serves its
 * covers to browsers with `Access-Control-Allow-Origin: *`, so the web app
 * loads them directly. CachedImage requests them in CORS mode.
 */
export const needsImageProxy = (url: string): boolean =>
  needsProxy(url) && !isOnHost(url, 'standardebooks.org');

/**
 * On iOS/macOS the webview serves the app from the secure `tauri://localhost`
 * origin, so a plain-http cover in an <img> is mixed content. WebKit's Local
 * Network Access rules only let it through when the host is an address WebKit
 * classifies as local (e.g. 192.168.x.x); a Tailscale 100.x address or any
 * hostname is blocked before a request is ever sent (#6637). Such images are
 * downloaded natively into the cache instead.
 */
export const needsNativeImageFetch = (url: string): boolean => {
  return isTauriAppPlatform() && url.startsWith('http:');
};

/**
 * tauri-plugin-http appends the webview origin (`tauri://localhost`, or
 * `http://tauri.localhost` on Android/Windows) as the Origin header of every
 * request unless the caller sets one. A native client has no business
 * asserting a browser origin, and any Origin-checking middlebox in front of
 * the catalog rejects the unrecognized value with 403 before authentication
 * ever happens: in #5698 the nginx reverse proxy in front of Komga answered
 * 403 and Komga itself logged no request at all. An explicit empty Origin
 * instructs the plugin (built with the `unsafe-headers` feature, see
 * `src-tauri/Cargo.toml`) to drop the header entirely, matching what native
 * OPDS clients send.
 *
 * Applied to the assembled header set rather than spread ahead of it, because
 * header names are case-insensitive on the wire but not in a JS object: a
 * custom header spelled `origin` would survive alongside `Origin` as a second
 * key, and the plugin's `new Headers()` merges the pair into `", https://..."`
 * — which is neither empty (so the plugin keeps it) nor a valid Origin. The
 * case-insensitive check keeps a user-defined Origin of any spelling intact.
 */
export const withOriginSuppressed = (headers: Record<string, string>): Record<string, string> =>
  isTauriAppPlatform() && !Object.keys(headers).some((key) => key.toLowerCase() === 'origin')
    ? { Origin: '', ...headers }
    : headers;

const PROXY_OVERRIDES: Record<string, string> = {
  'standardebooks.org': NODE_OPDS_PROXY_URL,
};

const getProxyBaseUrl = (url: string): string => {
  for (const [domain, proxyUrl] of Object.entries(PROXY_OVERRIDES)) {
    if (isOnHost(url, domain)) {
      return proxyUrl;
    }
  }
  return OPDS_PROXY_URL;
};

/**
 * Generate proxied URL for OPDS requests
 */
export const getProxiedURL = (
  url: string,
  stream = false,
  customHeaders: CustomHeaders = {},
): string => {
  if (url.startsWith('http')) {
    const { url: cleanUrl } = extractCredentialsFromURL(url);
    const params = new URLSearchParams();
    params.append('url', cleanUrl);
    params.append('stream', `${stream}`);
    const serializedHeaders = serializeCustomHeaders(customHeaders);
    if (serializedHeaders) {
      params.append('headers', serializedHeaders);
    }
    const baseUrl = getProxyBaseUrl(url);
    const proxyUrl = `${baseUrl}?${params.toString()}`;
    return proxyUrl;
  }
  return url;
};

export const createOPDSWebFetcher = (
  url: string,
  customHeaders: CustomHeaders = {},
  stream = false,
  defaults: HeadersInit = {},
): typeof fetch => {
  const direct = getOPDSDirectFetchOptions(url, customHeaders);
  const proxyUrl = getProxiedURL(url, stream, customHeaders);
  let usingProxy = !direct;
  return async (_input, init) => {
    const requestHeaders = new Headers(init?.headers);
    const rangeRequest = requestHeaders.has('Range');
    if (!usingProxy && direct) {
      const headers = new Headers(defaults);
      new Headers(normalizeCustomHeaders(customHeaders)).forEach((value, key) =>
        headers.set(key, value),
      );
      requestHeaders.forEach((value, key) => headers.set(key, value));
      try {
        return await window.fetch(url, { ...init, ...direct, headers });
      } catch (error) {
        if (!(error instanceof TypeError) || init?.signal?.aborted || rangeRequest) {
          throw error;
        }
        usingProxy = true;
      }
    }
    if (rangeRequest) {
      throw new Error('The OPDS proxy does not support byte ranges');
    }
    return window.fetch(proxyUrl, init);
  };
};

/**
 * Parse Digest authentication challenge from WWW-Authenticate header
 */
export const parseDigestChallenge = (challenge: string): Record<string, string> => {
  const params: Record<string, string> = {};
  const regex = /(\w+)=["']?([^"',]+)["']?/g;
  let match;

  while ((match = regex.exec(challenge)) !== null) {
    params[match[1]!] = match[2]!;
  }

  return params;
};

/**
 * Generate Digest authentication response hash
 */
const generateDigestResponse = (
  username: string,
  password: string,
  params: Record<string, string>,
  method: string,
  uri: string,
  nc: string,
  cnonce: string,
) => {
  const realm = params['realm'];
  const nonce = params['nonce'];
  const qop = params['qop'];
  const algorithm = params['algorithm'];

  let ha1 = md5(`${username}:${realm}:${password}`);

  if (algorithm && algorithm.toLowerCase() === 'md5-sess') {
    ha1 = md5(`${ha1}:${nonce}:${cnonce}`);
  }

  const ha2 = md5(`${method}:${uri}`);

  let response: string;

  if (qop) {
    response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`);
  } else {
    response = md5(`${ha1}:${nonce}:${ha2}`);
  }

  return response;
};

/**
 * Create Digest Authorization header
 */
export const createDigestAuth = async (
  username: string,
  password: string,
  wwwAuthenticate: string,
  method: string,
  uri: string,
  nonceCount = 1,
): Promise<string> => {
  const params = parseDigestChallenge(wwwAuthenticate);
  const cnonce = Math.random().toString(36).slice(2);
  const nc = nonceCount.toString(16).padStart(8, '0');
  const response = await generateDigestResponse(
    username,
    password,
    params,
    method,
    uri,
    nc,
    cnonce,
  );

  const parts = [
    `username="${username}"`,
    `realm="${params['realm']}"`,
    `nonce="${params['nonce']}"`,
    `uri="${uri}"`,
    `response="${response}"`,
  ];

  if (params['algorithm']) {
    parts.push(`algorithm="${params['algorithm']}"`);
  }

  if (params['opaque']) {
    parts.push(`opaque="${params['opaque']}"`);
  }

  if (params['qop']) {
    parts.push(`qop="auth"`);
    parts.push(`nc=${nc}`);
    parts.push(`cnonce="${cnonce}"`);
  }

  return `Digest ${parts.join(', ')}`;
};

/**
 * Create Basic Authorization header
 */
export const createBasicAuth = (username: string, password: string): string => {
  const credentials = `${username}:${password}`;
  const utf8Bytes = new TextEncoder().encode(credentials);
  const encoded = btoa(String.fromCharCode(...utf8Bytes));
  return `Basic ${encoded}`;
};

/**
 * Probe URL for authentication requirements using HEAD request
 * Returns auth header if authentication is needed, null otherwise
 */
export const probeAuth = async (
  url: string,
  username?: string,
  password?: string,
  useProxy = false,
  customHeaders: CustomHeaders = {},
  allowSelfSignedCert = false,
): Promise<string | null> => {
  const {
    url: cleanUrl,
    username: urlUsername,
    password: urlPassword,
  } = extractCredentialsFromURL(url);

  const finalUsername = username || urlUsername;
  const finalPassword = password || urlPassword;
  const normalizedCustomHeaders = normalizeCustomHeaders(customHeaders);

  // No credentials provided, can't generate auth header
  if (!finalUsername || !finalPassword) {
    return null;
  }

  const defaults = {
    'User-Agent': READEST_OPDS_USER_AGENT,
    Accept: 'application/atom+xml, application/xml, text/xml, */*',
  };
  const webTransport = useProxy && isWebAppPlatform();
  const headers: Record<string, string> = webTransport
    ? {}
    : withOriginSuppressed({ ...defaults, ...normalizedCustomHeaders });
  const fetch = isTauriAppPlatform()
    ? tauriFetch
    : webTransport
      ? createOPDSWebFetcher(cleanUrl, normalizedCustomHeaders, false, defaults)
      : window.fetch;
  const res = await tlsFetch(fetch, cleanUrl, { method: 'HEAD', headers }, allowSelfSignedCert);

  // Check if authentication is required
  if (res.status === 401 || res.status === 403) {
    const wwwAuthenticate = res.headers.get('WWW-Authenticate');
    if (wwwAuthenticate) {
      if (wwwAuthenticate.toLowerCase().startsWith('digest')) {
        const urlObj = new URL(cleanUrl);
        return await createDigestAuth(
          finalUsername,
          finalPassword,
          wwwAuthenticate,
          'GET',
          urlObj.pathname + urlObj.search,
        );
      } else if (wwwAuthenticate.toLowerCase().startsWith('basic')) {
        return createBasicAuth(finalUsername, finalPassword);
      }
    } else {
      // Fallback to Basic auth if no WWW-Authenticate header
      // some older Calibre-Web versions behave this way, see issue #2656
      return createBasicAuth(finalUsername, finalPassword);
    }
  }

  // Komga returns 200 even if requires auth, so we return Basic auth header in this case
  return createBasicAuth(finalUsername, finalPassword);
};

export const probeFilename = async (headers: Record<string, string>) => {
  const contentDisposition = headers['content-disposition'];
  if (contentDisposition) {
    // 1. Try RFC 5987 format (filename*=utf-8''encoded_name)
    const extendedMatch = contentDisposition.match(
      /filename\*\s*=\s*(?:utf-8|UTF-8)'[^']*'([^;\s]+)/i,
    );
    if (extendedMatch?.[1]) {
      try {
        return decodeURIComponent(extendedMatch[1]);
      } catch (e) {
        // If decoding fails, ignore and proceed to the next format
        console.warn('Failed to decode filename*', e);
      }
    }

    // 2. Try standard quoted format (supports spaces, apostrophes, and escaped quotes)
    const quotedMatch = contentDisposition.match(/filename\s*=\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1/i);
    if (quotedMatch?.[2]) {
      // Unescape characters (e.g., \" becomes ")
      const unescaped = quotedMatch[2].replace(/\\(.)/g, '$1');
      try {
        // Attempt to decode in case the server incorrectly applied URL encoding
        return decodeURIComponent(unescaped);
      } catch {
        // If decoding fails (e.g., literal '%' symbols), return the unescaped string as-is
        return unescaped;
      }
    }

    // 3. Fallback: standard format without quotes
    const plainMatch = contentDisposition.match(/filename\s*=\s*([^;\s]+)/i);
    if (plainMatch?.[1]) {
      try {
        return decodeURIComponent(plainMatch[1]);
      } catch {
        return plainMatch[1];
      }
    }
  }

  return '';
};

/**
 * Perform authenticated HTTP request with retry logic for Digest/Basic auth
 */
export const fetchWithAuth = async (
  url: string,
  username?: string,
  password?: string,
  useProxy = false,
  options: RequestInit = {},
  customHeaders: CustomHeaders = {},
  allowSelfSignedCert = false,
): Promise<Response> => {
  const {
    url: cleanUrl,
    username: urlUsername,
    password: urlPassword,
  } = extractCredentialsFromURL(url);

  const finalUsername = username || urlUsername;
  const finalPassword = password || urlPassword;
  const normalizedCustomHeaders = normalizeCustomHeaders(customHeaders);

  // Send Basic auth preemptively when credentials are available. Servers that
  // allow anonymous access (e.g. Calibre-Web) return 200 without a challenge,
  // so the user keeps seeing guest content unless the auth header is included
  // on the first request. Digest auth can't be sent preemptively (it needs the
  // server's nonce), so Digest servers still fall through to the retry below.
  const preemptiveAuth =
    finalUsername && finalPassword ? createBasicAuth(finalUsername, finalPassword) : null;

  const requestOptions = { ...options, method: options.method || 'GET' };
  const defaults = {
    'User-Agent': READEST_OPDS_USER_AGENT,
    Accept: 'application/atom+xml, application/xml, text/xml, */*',
  };
  const webTransport = useProxy && isWebAppPlatform();
  const baseHeaders: Record<string, string> = {
    ...(webTransport ? {} : withOriginSuppressed({ ...defaults, ...normalizedCustomHeaders })),
    ...Object.fromEntries(new Headers(options.headers)),
  };
  const headers: Record<string, string> = {
    ...baseHeaders,
    ...(preemptiveAuth ? { Authorization: preemptiveAuth } : {}),
  };

  const fetch = isTauriAppPlatform()
    ? tauriFetch
    : webTransport
      ? createOPDSWebFetcher(cleanUrl, normalizedCustomHeaders, false, defaults)
      : window.fetch;
  let res = await tlsFetch(fetch, cleanUrl, { ...requestOptions, headers }, allowSelfSignedCert);

  // Calibre in 'digest' (or 'auto' over http) mode rejects a Basic
  // Authorization header outright with 400 "Unsupported authentication
  // method" instead of returning a 401 challenge, so the preemptive Basic
  // header would dead-end the request. Re-issue it without credentials to
  // surface the WWW-Authenticate challenge and let the retry below negotiate
  // the scheme the server actually wants.
  if (res.status === 400 && preemptiveAuth) {
    res = await tlsFetch(
      fetch,
      cleanUrl,
      { ...requestOptions, headers: baseHeaders },
      allowSelfSignedCert,
    );
  }

  // Handle authentication if needed
  if (!res.ok && (res.status === 401 || res.status === 403) && finalUsername && finalPassword) {
    const wwwAuthenticate = res.headers.get('WWW-Authenticate');
    if (wwwAuthenticate) {
      let authHeader: string | null = null;

      if (wwwAuthenticate.toLowerCase().startsWith('digest')) {
        const urlObj = new URL(cleanUrl);
        authHeader = await createDigestAuth(
          finalUsername,
          finalPassword,
          wwwAuthenticate,
          options.method || 'GET',
          urlObj.pathname + urlObj.search,
        );
      } else if (wwwAuthenticate.toLowerCase().startsWith('basic')) {
        authHeader = createBasicAuth(finalUsername, finalPassword);
      }

      // Skip the retry when it would just repeat the preemptive Basic header
      // we already sent (the credentials are simply wrong in that case).
      if (authHeader && authHeader !== preemptiveAuth) {
        res = await tlsFetch(
          fetch,
          cleanUrl,
          {
            ...requestOptions,
            headers: { ...headers, Authorization: authHeader },
          },
          allowSelfSignedCert,
        );
      }
    }
  }

  return res;
};

export const prepareOPDSDownload = async (
  url: string,
  { username, password, customHeaders = {} }: OPDSCredentials,
  allowSelfSignedCert: boolean,
  accept = '*/*',
) => {
  const web = isWebAppPlatform();
  const defaults = { 'User-Agent': READEST_OPDS_USER_AGENT, Accept: accept };
  const headers: Record<string, string> = web
    ? {}
    : { ...defaults, ...normalizeCustomHeaders(customHeaders) };
  if (username || password) {
    const auth = await probeAuth(url, username, password, web, customHeaders, allowSelfSignedCert);
    if (auth) headers['Authorization'] = auth;
  }
  return {
    url,
    headers,
    webFetch: web ? createOPDSWebFetcher(url, customHeaders, true, defaults) : undefined,
  };
};
