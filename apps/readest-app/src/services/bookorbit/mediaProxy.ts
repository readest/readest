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

/**
 * iOS App Transport Security refuses plain http to a named host, for AVPlayer
 * and URLSession alike; IP addresses are exempt. The whole-track path fetches
 * through the HTTP plugin, which it doesn't cover.
 */
const blockedByATS = (serverUrl: string): boolean => {
  const { protocol, hostname } = new URL(serverUrl);
  return protocol === 'http:' && !/^(\d{1,3}(\.\d{1,3}){3}|\[.*\])$/.test(hostname);
};

/**
 * Hand the server's current credentials to whatever fetches the audio, and
 * return how a server URL becomes one a player can stream, or null where
 * nothing can (the web build, a proxy that failed to start).
 */
const grantStream = async (
  client: BookOrbitClient,
  origin: string,
): Promise<((upstreamUrl: string) => string) | null> => {
  if (getInitializedAppService()?.isIOSApp) {
    if (blockedByATS(client.serverUrl)) return null;
    const { username, password, apiKey } = client.server;
    await invoke('plugin:native-tts|playout_control', {
      payload: {
        action: 'set-stream-auth',
        // BookOrbit's audiobook route only: another service on the same host
        // never gets these headers.
        path: `${client.serverUrl}/api/v1/audiobooks/`,
        headers: { ...client.customHeaders, Authorization: `Bearer ${client.accessToken}` },
        allowSelfSignedCert: client.allowSelfSignedCert,
        // A password login's token lasts 15 minutes, and this WebView, which
        // renews it, is suspended while the phone is locked: the native loader
        // signs in again itself when a read is refused. An API key doesn't
        // expire.
        ...(apiKey
          ? {}
          : {
              loginUrl: `${client.serverUrl}/api/v1/auth/login`,
              loginBody: JSON.stringify({ username, password }),
            }),
      },
    });
    return (upstreamUrl) => upstreamUrl;
  }
  const base = await getMediaProxyBase({
    origin,
    authorization: `Bearer ${client.accessToken}`,
    headers: client.customHeaders,
    allowSelfSignedCert: client.allowSelfSignedCert,
  });
  return base ? (upstreamUrl) => proxiedMediaUrl(base, upstreamUrl) : null;
};

/** Re-register the origin with a freshly minted token. */
const refresh = async (): Promise<void> => {
  const client = createBookOrbitClient();
  const origin = client && originOf(client.serverUrl);
  if (!client || !origin) return;
  try {
    await client.refreshAccessToken();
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
 */
export const openBookOrbitMediaProxy = async (
  client: BookOrbitClient,
): Promise<((contentPath: string) => string) | null> => {
  const origin = originOf(client.serverUrl);
  if (!origin) return null;
  // Narration resolves tracks from a client that has issued no API call yet,
  // so there may be no bearer to register.
  if (!client.accessToken) {
    try {
      await client.refreshAccessToken();
    } catch {
      return null;
    }
  }
  const streamUrl = await grantStream(client, origin).catch(() => null);
  if (!streamUrl) return null;

  // Kept for the life of the process rather than per session: a media element
  // can request bytes long after the track was loaded, and the timer is one
  // login every ten minutes against the user's own server.
  if (!refreshTimer) refreshTimer = setInterval(() => void refresh(), PROXY_REFRESH_MS);
  // The server URL, not its origin: a server under a subpath serves its assets there too.
  return (contentPath: string) => streamUrl(`${client.serverUrl}${contentPath}`);
};
