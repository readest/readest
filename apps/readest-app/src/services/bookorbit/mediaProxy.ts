// Streaming BookOrbit audio through the loopback media proxy.
//
// The proxy (see services/audiobook/mediaProxy and src-tauri/src/media_proxy.rs)
// is a real `http://127.0.0.1:<port>/<secret>` origin, which is what makes it
// the right transport here. BookOrbit serves its audio with
// `Cross-Origin-Resource-Policy: same-origin`, and under CEF a custom URI
// scheme cannot serve a range that starts anywhere but byte 0 (Chromium
// 40739128) -- so neither a direct URL nor a scheme of our own can stream and
// seek. The proxy fetches upstream in Rust, where CORP does not apply, and
// Chromium treats the loopback URL as ordinary network traffic, so `Range`
// works and only the part being listened to is fetched.
//
// The bearer lives proxy-side, keyed by origin: it never enters the URL a
// media element is given, and refreshing it leaves that URL valid.
//
// iOS has no proxy: its AVPlayer streams the server's own URL, and the
// native-tts plugin's RemoteStreamLoader sends the headers registered here
// with each request it makes (#8870).
import { invoke } from '@tauri-apps/api/core';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { getMediaProxyBase } from '@/services/audiobook/mediaProxy';
import { proxiedMediaUrl } from '@/services/audiobook/mediaProxy';
import { getInitializedAppService } from '@/services/environment';
import { BookOrbitClient } from './client';
import { createBookOrbitClient } from './createClient';

/**
 * How often the registered bearer is replaced.
 *
 * BookOrbit's access token lasts 15 minutes, and the bytes are fetched by the
 * proxy rather than by the client, so an expiring token produces no 401 the
 * client could react to -- only a track that stops mid-chapter.
 */
export const PROXY_REFRESH_MS = 10 * 60 * 1000;

const originOf = (serverUrl: string): string | null => {
  try {
    return new URL(serverUrl).origin;
  } catch {
    return null;
  }
};

let refreshTimer: ReturnType<typeof setInterval> | null = null;

/** The origin the loopback proxy holds the server's credentials for. */
let proxyOrigin: string | null = null;

/** Counts Disconnects: what began before one gives no credentials after it. */
let revocations = 0;
export const bookOrbitRevocations = (): number => revocations;

/**
 * Sends one grant or clearing at a time. The app runs each command on a thread
 * of its own, so a clearing sent right behind a grant could come first.
 */
let lastSent: Promise<unknown> = Promise.resolve();
const inTurn = <T>(send: () => Promise<T>): Promise<T> => {
  const sent = lastSent.then(send);
  lastSent = sent.catch(() => {});
  return sent;
};

const IP_HOST = /^(\d{1,3}(\.\d{1,3}){3}|\[.*\])$/;

/** A server that completes TLS but never answers would hold the book from opening. */
const TRUST_CHECK_TIMEOUT_MS = 15_000;

/**
 * Whether the native player can reach the server at all. App Transport
 * Security refuses plain http to a named host, and a certificate the system
 * doesn't trust there however the loader answers the challenge (only an ATS
 * exception lets trust be relaxed); IP addresses are outside ATS. A server
 * allowed a self-signed certificate is reached once with verification on.
 * The whole-track path goes through the HTTP plugin, which ATS doesn't cover.
 */
const nativeCanReach = async (url: URL, allowSelfSignedCert: boolean): Promise<boolean> => {
  if (IP_HOST.test(url.hostname)) return true;
  if (url.protocol === 'http:') return false;
  if (!allowSelfSignedCert) return true;
  // A timer, not an abort signal: one firing after tauriFetch has finished
  // raises an unhandled "resource id is invalid".
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), TRUST_CHECK_TIMEOUT_MS);
  });
  const reached = tauriFetch(url.href, { method: 'HEAD' }).then(
    async (res) => {
      await res.arrayBuffer();
      return true;
    },
    () => false,
  );
  return Promise.race([reached, timedOut]).finally(() => clearTimeout(timer));
};

// iOS: the server base the native player holds a grant for, and a count of
// grant attempts, so one a later attempt overtook changes nothing.
let nativeBase: string | null = null;
let nativeAttempts = 0;

/** Drop the native grant: its bearer and sign-in must not outlive the server. */
const revokeNativeStream = async (): Promise<void> => {
  nativeBase = null;
  await inTurn(() =>
    invoke('plugin:native-tts|playout_control', { payload: { action: 'clear-stream-auth' } }),
  );
};

/**
 * iOS: grant the native player the server's credentials, and stream from the
 * server itself. The grant, the sign-in and the tracks share one base, with
 * the scheme and host lowercased: a form may save "Https://", which the
 * native player would read as a file path.
 */
const grantNativeStream = async (
  client: BookOrbitClient,
): Promise<((contentPath: string) => string) | null> => {
  const attempt = ++nativeAttempts;
  const url = new URL(client.serverUrl);
  const base = `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  const reachable = await nativeCanReach(url, client.allowSelfSignedCert);
  if (attempt !== nativeAttempts) return null;
  if (!reachable) {
    // A failed check for the server already granted (a blip on a refresh)
    // keeps its grant; another server's must not outlive the switch.
    if (nativeBase !== base) await revokeNativeStream();
    return null;
  }
  const { username, password, apiKey } = client.server;
  // The bearer wins: a custom "authorization" in another case would ride
  // beside it in whatever order the native dictionary iterates.
  const headers = Object.fromEntries(
    Object.entries(client.customHeaders).filter(([name]) => name.toLowerCase() !== 'authorization'),
  );
  nativeBase = base;
  const grant = {
    payload: {
      action: 'set-stream-auth',
      // BookOrbit's audiobook route only: another service on the same host
      // never gets these headers.
      path: `${base}/api/v1/audiobooks/`,
      headers: { ...headers, Authorization: `Bearer ${client.accessToken}` },
      allowSelfSignedCert: client.allowSelfSignedCert,
      // A password login's token lasts 15 minutes, and this WebView, which
      // renews it, is suspended while the phone is locked: the native loader
      // signs in again itself when a read is refused. An API key doesn't
      // expire.
      ...(apiKey
        ? {}
        : {
            loginUrl: `${base}/api/v1/auth/login`,
            loginBody: JSON.stringify({ username, password }),
          }),
    },
  };
  await inTurn(() => invoke('plugin:native-tts|playout_control', grant));
  return (contentPath) => `${base}${contentPath}`;
};

/**
 * Hand the server's current credentials to whatever fetches the audio, and
 * return how an asset's server-relative path becomes a URL a player can
 * stream, or null where nothing can (the web build, a proxy that failed to
 * start, a server iOS can't reach natively).
 */
const grantStream = async (
  client: BookOrbitClient,
  origin: string,
): Promise<((contentPath: string) => string) | null> => {
  if (getInitializedAppService()?.isIOSApp) return grantNativeStream(client);
  proxyOrigin = origin;
  const base = await inTurn(() =>
    getMediaProxyBase({
      origin,
      authorization: `Bearer ${client.accessToken}`,
      headers: client.customHeaders,
      allowSelfSignedCert: client.allowSelfSignedCert,
    }),
  );
  // The server URL, not its origin: a server under a subpath serves its assets there too.
  return base ? (contentPath) => proxiedMediaUrl(base, `${client.serverUrl}${contentPath}`) : null;
};

/** Disconnected: whatever fetches the audio keeps no credentials for the server. */
export const revokeBookOrbitStream = async (): Promise<void> => {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  revocations++;
  nativeAttempts++;
  if (nativeBase !== null) await revokeNativeStream().catch(() => {});
  if (proxyOrigin === null) return;
  const origin = proxyOrigin;
  proxyOrigin = null;
  await inTurn(() => getMediaProxyBase({ origin, authorization: '', headers: {} }));
};

/** Re-register the origin with a freshly minted token. */
const refresh = async (): Promise<void> => {
  const client = createBookOrbitClient();
  const origin = client && originOf(client.serverUrl);
  if (!client || !origin) return revokeBookOrbitStream();
  const before = revocations;
  try {
    await client.refreshAccessToken();
    if (revocations !== before) return;
    await grantStream(client, origin);
  } catch {
    // A server that is briefly unreachable keeps the token it has; the next
    // tick tries again.
  }
};

/**
 * A function turning an asset's server-relative path into a streamable URL, or
 * null where nothing can stream it (see grantStream) and the caller must fall
 * back to fetching whole tracks. On iOS the URL is the server's own, which only
 * the native player can open.
 *
 * `since` is bookOrbitRevocations() from when `client` was made, for a caller
 * that waited for the server before this.
 */
export const openBookOrbitMediaProxy = async (
  client: BookOrbitClient,
  since = revocations,
): Promise<((contentPath: string) => string) | null> => {
  const origin = originOf(client.serverUrl);
  if (!origin || revocations !== since) return null;
  // Narration resolves tracks from a client that has issued no API call yet,
  // so there may be no bearer to register.
  if (!client.accessToken) {
    try {
      await client.refreshAccessToken();
    } catch {
      return null;
    }
    if (revocations !== since) return null;
  }
  const streamUrl = await grantStream(client, origin).catch(() => null);
  if (!streamUrl || revocations !== since) return null;

  // Kept for the life of the process rather than per session: a media element
  // can request bytes long after the track was loaded, and the timer is one
  // login every ten minutes against the user's own server.
  if (!refreshTimer) refreshTimer = setInterval(() => void refresh(), PROXY_REFRESH_MS);
  return streamUrl;
};
