import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import { repairOPDSXML } from '@/services/opds/repairXML';
import { NextRequest, NextResponse } from 'next/server';
import { deserializeCustomHeaders } from '@/utils/customHeaders';
import { isBlockedHost } from '@/utils/network';
import { publicFetch } from '@/utils/publicFetch';

// Cap redirect hops so the SSRF host check below can re-run on every one.
const MAX_REDIRECTS = 5;

// Keep this server-only setting at request time so prebuilt Docker images can
// opt specific catalogs into private-network access. Re-check every redirect.
const isPrivateHostAllowed = (hostname: string) => {
  if (process.env.NODE_ENV === 'development') return true;
  const normalize = (host: string) => {
    const value = host.trim().toLowerCase().replace(/\.+$/, '');
    if (/^\[[\da-f:.]+\]$/.test(value)) {
      try {
        return new URL(`http://${value}`).hostname;
      } catch {
        return '';
      }
    }
    return value;
  };
  return (process.env['READEST_TRUSTED_PRIVATE_HOSTS'] ?? '')
    .split(',')
    .some((host) => normalize(host) !== '' && normalize(host) === normalize(hostname));
};

/**
 * Fetch the target while running the SSRF host check on every redirect hop.
 * `fetch`'s default `redirect: 'follow'` would let a public URL 302 to an
 * internal address (e.g. the cloud metadata endpoint) after our initial host
 * check passed, so we follow redirects manually and re-validate each hop.
 * Throws `SsrfBlockedError` when a hop targets a blocked host or scheme.
 */
class SsrfBlockedError extends Error {}

const sanitizeXmlBuffer = (buf: ArrayBuffer): ArrayBuffer => {
  let text = '';
  const bytes = new Uint8Array(buf);
  for (const byte of bytes) text += String.fromCharCode(byte);

  const out = repairOPDSXML(text);
  const outBytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) outBytes[i] = out.charCodeAt(i) & 0xff;
  return outBytes.buffer;
};

// A web download that lost its connection asks for the rest of the file (#8128).
const RANGE_HEADERS = ['Range', 'If-Range'];

async function fetchFollowingRedirects(
  startUrl: string,
  init: { method: 'GET' | 'HEAD'; headers: Headers; signal: AbortSignal },
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = startUrl;
  let headers = new Headers(init.headers);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new SsrfBlockedError('Only http(s) URLs are supported');
    }
    const allowPrivateHost = isPrivateHostAllowed(parsed.hostname);
    if (!allowPrivateHost && isBlockedHost(parsed.hostname)) {
      throw new SsrfBlockedError('This URL is not allowed');
    }
    const response = allowPrivateHost
      ? await fetch(currentUrl, { ...init, headers, redirect: 'manual' })
      : await publicFetch(currentUrl, { ...init, headers });
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      const nextUrl = new URL(response.headers.get('location')!, currentUrl);
      if (nextUrl.origin !== parsed.origin) {
        // Custom catalog headers can contain secrets too. Never restore them
        // if a later redirect returns to the original origin.
        const kept = new Headers({
          'User-Agent': READEST_OPDS_USER_AGENT,
          Accept: 'application/atom+xml, application/xml, text/xml, application/json, */*',
        });
        for (const name of RANGE_HEADERS) {
          const value = headers.get(name);
          if (value) kept.set(name, value);
        }
        headers = kept;
      }
      await response.body?.cancel();
      currentUrl = nextUrl.toString();
      continue;
    }
    return { response, finalUrl: currentUrl };
  }
  throw new SsrfBlockedError('Too many redirects');
}

async function handleRequest(request: NextRequest, method: 'GET' | 'HEAD') {
  // Cloudflare Workers incorrectly decodes %26 to & in the url parameter value,
  // causing query parameters within the proxied URL (like &start_index=26) to be
  // treated as separate top-level parameters instead of part of the url value.
  // We work around this by manually extracting the url parameter - capturing everything
  // from 'url=' until we hit our known parameters (&stream=, &auth=, or &headers=), then decoding it.
  const fullUrl = request.url;
  const urlParamStart = fullUrl.indexOf('url=') + 4;
  const streamParam = fullUrl.lastIndexOf('&stream=');
  const authParam = fullUrl.lastIndexOf('&auth=');
  const headersParam = fullUrl.lastIndexOf('&headers=');
  const urlParamEnd = Math.min(
    ...[streamParam, authParam, headersParam].filter((i) => i > 0),
    fullUrl.length,
  );
  const encodedUrl = fullUrl.substring(urlParamStart, urlParamEnd);
  const url = decodeURIComponent(encodedUrl);
  // Clients send the catalog credential as a request header; older clients
  // still put it in the `auth` query parameter.
  const auth = request.headers.get('authorization') || request.nextUrl.searchParams.get('auth');
  const stream = request.nextUrl.searchParams.get('stream');
  const customHeaders = deserializeCustomHeaders(request.nextUrl.searchParams.get('headers'));

  if (!url) {
    return NextResponse.json(
      { error: 'Missing URL parameter. Usage: /api/opds/proxy?url=YOUR_OPDS_URL' },
      { status: 400 },
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return NextResponse.json({ error: 'Invalid URL format' }, { status: 400 });
  }

  // SSRF guard: this proxy fetches an arbitrary client-supplied URL server-side,
  // so reject non-http(s) schemes and internal/loopback/link-local targets
  // before making any request (the redirect loop re-checks every hop).
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return NextResponse.json({ error: 'Only http(s) URLs are supported' }, { status: 400 });
  }
  if (!isPrivateHostAllowed(parsedUrl.hostname) && isBlockedHost(parsedUrl.hostname)) {
    return NextResponse.json({ error: 'This URL is not allowed' }, { status: 400 });
  }

  try {
    console.log(`[OPDS Proxy] ${method}: ${url}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    const headers = new Headers({
      'User-Agent': READEST_OPDS_USER_AGENT,
      Accept: 'application/atom+xml, application/xml, text/xml, application/json, */*',
    });

    for (const [key, value] of Object.entries(customHeaders)) {
      headers.set(key, value);
    }

    if (auth) {
      headers.set('Authorization', auth);
    }

    for (const name of RANGE_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const { response, finalUrl } = await fetchFollowingRedirects(url, {
      method,
      headers,
      signal: controller.signal,
    });

    clearTimeout(timeout);

    // Headers that must NOT be forwarded as-is when we proxy the body:
    //  - content-encoding: fetch() has already decoded gzip/br/deflate, so
    //    the body the client receives is plain. Forwarding the original
    //    Content-Encoding makes the browser try to decode it again, which
    //    truncates or empties the response. This was the cause of
    //    Content-Length: 0 / 0-byte downloads from Calibre and similar.
    //  - content-length: must match the bytes we actually emit (post-decode).
    //    We set the right value below where we know it.
    //  - transfer-encoding / connection / keep-alive: hop-by-hop headers,
    //    must not cross the proxy boundary.
    //  - x-final-url: ours to set, below.
    //  - etag / last-modified / accept-ranges / content-range, when the body
    //    was content-encoded: they describe the encoded bytes, so a client
    //    resuming the decoded body from them would corrupt the file.
    const contentEncoding = response.headers.get('Content-Encoding');
    const excludedHeaders = new Set([
      'content-encoding',
      'content-length',
      'transfer-encoding',
      'connection',
      'keep-alive',
      'x-final-url',
      ...(contentEncoding && contentEncoding !== 'identity'
        ? ['etag', 'last-modified', 'accept-ranges', 'content-range']
        : []),
    ]);

    // Upstream headers for the error path, minus the ones the decoded body
    // invalidates.
    const upstreamHeaders = Object.fromEntries(
      [...response.headers.entries()].filter(([key]) => !excludedHeaders.has(key.toLowerCase())),
    );

    if (!response.ok) {
      console.error(`[OPDS Proxy] HTTP ${response.status} for ${url}`);
      if (method === 'HEAD') {
        if (response.status === 401) {
          return new NextResponse(null, {
            status: 403,
            headers: {
              ...upstreamHeaders,
              'Cache-Control': 'no-store',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
              'Access-Control-Allow-Headers': 'Content-Type',
            },
          });
        }
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.text();
      if (response.status === 401) {
        return new NextResponse(data, {
          status: 403,
          headers: {
            ...upstreamHeaders,
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }
      return new NextResponse(data, {
        status: response.status,
        headers: {
          ...upstreamHeaders,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }

    const contentType = response.headers.get('Content-Type') || 'text/xml';
    const contentLength = response.headers.get('Content-Length');
    const transferEncoding = response.headers.get('Transfer-Encoding');
    const upstreamContentDisposition = response.headers.get('Content-Disposition');
    console.log(
      `[OPDS Proxy] upstream OK: ${url} ` +
        `content-type=${contentType} content-length=${contentLength ?? '(none)'} ` +
        `content-encoding=${contentEncoding ?? '(none)'} ` +
        `transfer-encoding=${transferEncoding ?? '(none)'} ` +
        `content-disposition=${upstreamContentDisposition ?? '(none)'}`,
    );

    // Use a Headers object so name comparison is case-insensitive — this
    // prevents the `content-type` (lowercase from Headers.entries) and
    // `Content-Type` (title-case override) duplication that produced
    // "application/epub+zip, application/epub+zip" responses.
    const buildResponseHeaders = (extras: Record<string, string>) => {
      const h = new Headers();
      for (const [key, value] of response.headers.entries()) {
        if (!excludedHeaders.has(key.toLowerCase())) {
          h.set(key, value);
        }
      }
      // Don't cache file downloads — a single broken response would otherwise
      // be cached for 5 minutes and keep returning 0 bytes. Catalog feeds
      // (XML/JSON) are still cacheable.
      const isFileDownload =
        stream === 'true' ||
        (upstreamContentDisposition ?? '').toLowerCase().includes('attachment');
      h.set(
        'Cache-Control',
        isFileDownload || auth || Object.keys(customHeaders).length
          ? 'no-store'
          : 'public, max-age=300',
      );
      // The catalog credential arrives in this header, so a cached guest feed
      // must not answer a signed-in request for the same URL.
      h.set('Vary', 'Authorization');
      h.set('Access-Control-Allow-Origin', '*');
      h.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      h.set('Access-Control-Allow-Headers', 'Content-Type');
      // A feed's relative links start from the path it was redirected to. After
      // a move to another host or https alone they work as they are, and keep
      // the address a downloaded book is recognised by.
      if (new URL(finalUrl).pathname !== parsedUrl.pathname) {
        h.set('X-Final-URL', finalUrl);
        h.append('Access-Control-Expose-Headers', 'X-Final-URL');
      }
      for (const [key, value] of Object.entries(extras)) {
        h.set(key, value);
      }
      return h;
    };

    if (method === 'HEAD') {
      console.log(`[OPDS Proxy] HEAD Success: ${url}`);
      return new NextResponse(null, {
        status: 200,
        headers: buildResponseHeaders({
          'Content-Type': contentType,
          ...(contentLength ? { 'Content-Length': contentLength } : {}),
        }),
      });
    }

    // Only a partial body keeps its status; other 2xx answers stay 200.
    const bodyStatus = response.status === 206 ? 206 : 200;
    if (stream === 'true' && contentLength && parseInt(contentLength) > 1024 * 1024) {
      console.log(`[OPDS Proxy] Streaming: ${url} (${contentLength} bytes)`);
      const headers = buildResponseHeaders({
        'Content-Type': contentType,
        // Surface the upstream length to the client without setting the real
        // Content-Length header (which must match the streamed bytes — and
        // we let Next.js / the runtime compute that).
        'X-Content-Length': contentLength,
        'Access-Control-Expose-Headers': 'X-Content-Length',
      });
      return new NextResponse(response.body, { status: bodyStatus, headers });
    } else {
      let buf = await response.arrayBuffer();
      if (contentType.toLowerCase().includes('xml')) {
        buf = sanitizeXmlBuffer(buf);
      }
      const length = buf.byteLength;
      console.log(`[OPDS Proxy] Buffered Success: ${url} (${length} bytes)`);
      return new NextResponse(buf, {
        status: bodyStatus,
        headers: buildResponseHeaders({
          'Content-Type': contentType,
          'Content-Length': length.toString(),
        }),
      });
    }
  } catch (error) {
    console.error('[OPDS Proxy] Error:', error);

    if (error instanceof SsrfBlockedError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    if (error instanceof Error) {
      if (error.name === 'AbortError') {
        return NextResponse.json(
          { error: 'Request timeout - the OPDS server took too long to respond' },
          { status: 504 },
        );
      }

      return NextResponse.json(
        {
          error: error.message,
          url: url,
          hint: 'Check if the OPDS URL is accessible and returns valid OPDS/Atom/JSON content',
        },
        { status: 500 },
      );
    }

    return NextResponse.json({ error: 'Failed to fetch OPDS feed', url: url }, { status: 500 });
  }
}

// Every upstream response, including errors and streamed downloads, is
// untrusted data. It must never set cookies, execute code, or install workers
// with the application's origin privileges.
function isolateProxyResponse(response: NextResponse): NextResponse {
  const allowedHeaders = new Set([
    'content-type',
    'content-length',
    'content-disposition',
    'content-range',
    'accept-ranges',
    'etag',
    'last-modified',
    'cache-control',
    'vary',
    'www-authenticate',
    'x-content-length',
    'x-final-url',
    'access-control-allow-origin',
    'access-control-allow-methods',
    'access-control-allow-headers',
    'access-control-expose-headers',
  ]);
  for (const key of [...response.headers.keys()]) {
    if (!allowedHeaders.has(key)) response.headers.delete(key);
  }
  const mime = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  const safeMime =
    /^(?:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+|text\/(?:plain|xml)|application\/(?:[a-z0-9.+-]+\+(?:xml|json)|xml|json|pdf|epub\+zip|zip|octet-stream))$/;
  if (!safeMime.test(mime)) response.headers.set('Content-Type', 'application/octet-stream');
  response.headers.set(
    'Content-Security-Policy',
    "sandbox; default-src 'none'; frame-ancestors 'none'",
  );
  response.headers.set('X-Content-Type-Options', 'nosniff');
  return response;
}

export async function GET(request: NextRequest) {
  return isolateProxyResponse(await handleRequest(request, 'GET'));
}

export async function HEAD(request: NextRequest) {
  return isolateProxyResponse(await handleRequest(request, 'HEAD'));
}

export async function OPTIONS(_: NextRequest) {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
