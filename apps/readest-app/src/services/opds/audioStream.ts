// Turning OPDS audio links into something an <audio> element can actually play.
//
// Audio NEVER goes through Readest's own proxy, unlike the feed and the
// download paths. An audiobook is hundreds of megabytes of somebody's private,
// self-hosted library; relaying that through Readest's servers would put real
// bandwidth cost on a shared deployment and route personal media through a
// third party the user never asked to involve. A feed is a few KB of metadata
// and the tradeoff there is different.
//
// That leaves the media element's own constraint: it fetches by URL and cannot
// attach an Authorization header. So:
//
//   no credentials  -> the catalog URL directly, on every platform. Media
//                      elements load cross-origin without CORS, so the browser
//                      (or WebView) issues its own Range requests straight to
//                      the origin and seeking is instant.
//   credentials, native -> the URL is not playable as-is, but Tauri's HTTP
//                      client is not bound by CORS, so the file is fetched with
//                      the auth header and played from a blob. Correct, though
//                      the whole file lands before playback.
//   M4B and M4A on Linux -> the WebView has no AAC decoder, and the native
//                      player that has one plays files only. The track is
//                      downloaded, with the headers if there are any (#9474).
//   credentials, web -> not possible. A cross-origin fetch needs CORS the
//                      catalog almost never sends, and the element cannot
//                      authenticate. Callers surface this rather than falling
//                      back to the proxy; see canStreamOpdsAudio.
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import {
  createBasicAuth,
  needsProxy,
  probeAuth,
  withOriginSuppressed,
} from '@/app/opds/utils/opdsReq';
import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import { isTauriAppPlatform } from '@/services/environment';
import type { AppService } from '@/types/system';
import { useSettingsStore } from '@/store/settingsStore';
import { getOPDSCatalogAuth } from '@/app/opds/utils/opdsAuth';
import { readContainerDuration } from '@/utils/containerDuration';
import type { FilePart } from '@/utils/containerDuration';
import { md5 } from '@/utils/md5';
import { getOSPlatform } from '@/utils/misc';
import { id3TagSize, parseMp3Duration } from '@/utils/mp3Duration';
import { INDETERMINATE_PROGRESS, tauriDownload, toProgressPercent } from '@/utils/transfer';
import { getAudioFormat } from '@/services/opds/formats';
import { allowsSelfSignedCert, tlsFetch } from '@/utils/tls';
import type { CustomHeaders } from '@/utils/customHeaders';

export interface OpdsAudioAuth {
  authHeader: string | null;
  customHeaders: CustomHeaders;
  /** The catalog was saved with credentials, whatever the probe made of them. */
  hasCredentials: boolean;
  /**
   * Origin of the catalog the credentials belong to. Track hrefs come out of
   * the feed, so a catalog can name any host it likes; credentials go only to
   * this one.
   */
  origin: string;
  /** The catalog accepts a self-signed certificate (see `allowsSelfSignedCert`). */
  allowSelfSignedCert: boolean;
}

const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

/**
 * Headers for one track request.
 *
 * The catalog's credentials are attached only when the track lives on the
 * catalog's own origin. A feed is remote data: nothing stops an entry pointing
 * its acquisition link at another host, and forwarding the user's catalog
 * password or Cloudflare Access headers there would hand them to whoever
 * controls it. A foreign host that legitimately serves the media (a CDN)
 * authenticates by signed URL, not by these headers, so dropping them costs
 * nothing.
 */
const trackHeaders = (href: string, auth: OpdsAudioAuth): Record<string, string> => {
  const base = { 'User-Agent': READEST_OPDS_USER_AGENT };
  if (auth.origin && originOf(href) !== auth.origin) {
    if (needsAudioAuth(auth)) {
      console.warn('[OPDS] not sending catalog credentials to', originOf(href));
    }
    return base;
  }
  return {
    ...base,
    ...auth.customHeaders,
    ...(auth.authHeader ? { Authorization: auth.authHeader } : {}),
  };
};

/** The catalog's certificate choice covers its own origin only, like its credentials. */
const trackAllowsSelfSignedCert = (href: string, auth: OpdsAudioAuth) =>
  auth.allowSelfSignedCert && (!auth.origin || originOf(href) === auth.origin);

/** Resolve the catalog's credentials once, for every track in a session. */
export const resolveOpdsAudioAuth = async (
  catalogId: string,
  probeUrl: string,
): Promise<OpdsAudioAuth> => {
  const settings = useSettingsStore.getState().settings;
  const catalog = settings.opdsCatalogs?.find((c) => c.id === catalogId);
  // Tracks on another origin get none of it (`trackHeaders`).
  const { username, password, customHeaders } = getOPDSCatalogAuth(catalog, catalog?.url ?? '');

  // Whether the catalog was saved WITH credentials is what decides the playback
  // path -- never whether the probe happened to succeed. `probeAuth` returns
  // null when only one half of the pair is stored, and throws outright if the
  // HEAD fails. Letting either downgrade us to an unauthenticated request is
  // what made the server answer 401 and the WebView pop its own Basic-auth
  // dialog, asking for the credentials the user already gave us (#6224).
  const origin = originOf(catalog?.url ?? '');
  const allowSelfSignedCert = allowsSelfSignedCert(catalog ?? {});
  const hasCredentials = !!(username || password);
  if (!hasCredentials) {
    return { authHeader: null, customHeaders, hasCredentials: false, origin, allowSelfSignedCert };
  }

  let authHeader: string | null = null;
  try {
    // The probe is itself a credentialed request, against a URL the feed chose,
    // so it gets the same origin check as the track requests below.
    if (origin && originOf(probeUrl) !== origin) throw new Error('foreign track origin');
    authHeader = await probeAuth(
      probeUrl,
      username,
      password,
      needsProxy(probeUrl),
      customHeaders,
      allowSelfSignedCert,
    );
  } catch {
    // The probe is an optimisation for servers that want Digest; Basic is the
    // right answer for everything else and costs nothing to assume.
    authHeader = null;
  }
  return {
    authHeader: authHeader ?? createBasicAuth(username, password),
    customHeaders,
    hasCredentials: true,
    origin,
    allowSelfSignedCert,
  };
};

/** True when the catalog needs credentials the media element cannot supply. */
export const needsAudioAuth = (auth: OpdsAudioAuth): boolean =>
  !!auth.hasCredentials || !!auth.authHeader || Object.keys(auth.customHeaders).length > 0;

/**
 * True when the URL can go straight to a media element, which is also the only
 * case that gets real Range streaming. An authenticated catalog cannot.
 */
export const canStreamOpdsAudio = (auth: OpdsAudioAuth): boolean => !needsAudioAuth(auth);

/**
 * Why an authenticated catalog cannot be played here, or null when it can.
 * Web has no route left once the proxy is off the table; native still does.
 */
export const opdsAudioBlocker = (href: string, auth: OpdsAudioAuth): 'web-auth' | null =>
  needsAudioAuth(auth) && needsProxy(href) ? 'web-auth' : null;

/** The URL to give the media element: always the catalog's own. */
export const buildOpdsAudioUrl = (href: string): string => href;

/**
 * Whole-file fetch for the BlobAudioClock fallback (authenticated native, or a
 * same-origin catalog on the web, kept out of the service worker cache).
 */
export const fetchOpdsAudioBlob = async (
  href: string,
  auth: OpdsAudioAuth,
  mimeType: string,
): Promise<Blob> => {
  const headers = withOriginSuppressed(trackHeaders(href, auth));
  const doFetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
  const res = await tlsFetch(
    doFetch,
    href,
    { headers, cache: 'no-store' },
    trackAllowsSelfSignedCert(href, auth),
  );
  if (!res.ok) throw new Error(`Failed to fetch audio: ${res.status} ${res.statusText}`);
  return new Blob([await res.arrayBuffer()], { type: mimeType });
};

/** Listed in Manage Cache too (CacheManagerWindow.tsx). */
const AUDIO_DIR = 'opds-audio';

/** The download under way, if any. */
let running: {
  file: string;
  done: Promise<void>;
  onPercent: (percent: number | null) => void;
} | null = null;

/**
 * Download a track for the native player and return the file's path. The last
 * one is kept, so opening the book again doesn't fetch it again.
 */
export const downloadOpdsAudioFile = async (input: {
  appService: AppService;
  href: string;
  /** Tells apart two recordings a catalog served at the same address. */
  duration: number;
  auth: OpdsAudioAuth;
  /**
   * -1 while the size is unknown, null once it is over. Not called when the
   * file is already here.
   */
  onPercent: (percent: number | null) => void;
}): Promise<string> => {
  const { appService, href, duration, auth, onPercent } = input;
  const file = `${AUDIO_DIR}/${md5(`${href} ${duration}`)}.m4b`;
  const path = await appService.resolveFilePath(file, 'Cache');
  if (await appService.exists(file, 'Cache')) return path;

  onPercent(INDETERMINATE_PROGRESS);
  if (running?.file === file) {
    // The book was stopped during its download, and opened again.
    running.onPercent = onPercent;
    await running.done;
    return path;
  }
  const download = { file, onPercent, done: Promise.resolve() };
  running = download;
  download.done = (async () => {
    try {
      // There is none before the first download.
      await appService.deleteDir(AUDIO_DIR, 'Cache', true).catch(() => {});
      await appService.createDir(AUDIO_DIR, 'Cache', true);
      const headers = await tauriDownload(
        href,
        path,
        // The last of these can come after the download's own answer.
        (progress) => {
          if (running === download) download.onPercent(Math.round(toProgressPercent(progress)));
        },
        trackHeaders(href, auth),
        undefined,
        true,
        trackAllowsSelfSignedCert(href, auth),
      );
      if (headers['content-type']?.startsWith('text/html')) {
        // A login page, say. Kept, it would be taken for the track every time.
        await appService.deleteFile(file, 'Cache');
        throw new Error('The catalog sent a web page for the track');
      }
    } finally {
      if (running === download) running = null;
      download.onPercent(null);
    }
  })();
  await download.done;
  return path;
};

/** How long to wait for one file's metadata before giving up on it. */
const PROBE_TIMEOUT_MS = 20000;

/**
 * Enough of an MP3 to carry the ID3 tag, first frame header and Xing tag, and
 * of the other formats to carry the header that gives their length.
 */
const HEAD_PROBE_BYTES = 16384;

/**
 * `length` bytes from `start`, or null when the server will not bound what it
 * sends. Bails rather than buffering whenever it cannot: a server that ignores
 * our Range and hands back a whole 30 MB track is exactly the case this exists
 * to avoid.
 */
const readRange = async (
  url: string,
  auth: OpdsAudioAuth,
  start: number,
  length: number,
): Promise<FilePart | null> => {
  const controller = new AbortController();
  // The abort below only fires once bytes arrive. A server that accepts the
  // request and then stalls would otherwise hold the whole session open, since
  // tracks are probed one after another.
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const headers = withOriginSuppressed({
      ...trackHeaders(url, auth),
      Range: `bytes=${start}-${start + length - 1}`,
    });
    const doFetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
    const res = await tlsFetch(
      doFetch,
      url,
      { headers, signal: controller.signal },
      trackAllowsSelfSignedCert(url, auth),
    );
    if (!res.ok) return null;
    const ranged = res.status === 206;
    // A server that ignored the range sends the file from its first byte, not
    // from `start`.
    if (!ranged && start > 0) {
      controller.abort();
      return null;
    }

    // `Content-Range: bytes 0-16383/31255480` carries the real total; a server
    // that ignored the range reports it in Content-Length instead. In a ranged
    // answer that is only the size of the part, so a Content-Range the web app
    // isn't allowed to see leaves the total unknown.
    const total = ranged
      ? Number(res.headers.get('Content-Range')?.split('/')[1])
      : Number(res.headers.get('Content-Length') ?? NaN);

    const body = res.body as ReadableStream<Uint8Array> | null;
    if (body?.getReader) {
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let read = 0;
      while (read < length) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        read += value.length;
      }
      // Stop the transfer: without this a 200 response keeps streaming the
      // whole file even though we have what we need.
      controller.abort();
      const bytes = new Uint8Array(read);
      let at = 0;
      for (const c of chunks) {
        bytes.set(c, at);
        at += c.length;
      }
      return { bytes, total };
    }
    if (ranged) {
      return { bytes: new Uint8Array(await res.arrayBuffer()), total };
    }
    // No stream to stop and no range honoured: reading the body here would
    // pull the entire track, which is the cost we are avoiding.
    controller.abort();
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

const AAC = 'audio/mp4; codecs="mp4a.40.2"';

/** What to ask the media element about each format. MP3 and WAV play everywhere. */
const PLAYED_AS: Record<string, string> = {
  m4b: AAC,
  m4a: AAC,
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg; codecs="opus"',
};

const canDecode = (format: string): boolean =>
  !PLAYED_AS[format] || new Audio().canPlayType(PLAYED_AS[format]) !== '';

/** A track the Linux app can play only as a file, with its native player. */
export const needsNativePlayer = (track: { href: string; mimeType?: string }): boolean => {
  if (!isTauriAppPlatform() || getOSPlatform() !== 'linux') return false;
  const format = getAudioFormat({ href: track.href, type: track.mimeType });
  return (format === 'm4b' || format === 'm4a') && !canDecode(format);
};

/**
 * Duration read from the file's own header, or NaN when that isn't possible.
 *
 * This is what keeps a multi-track audiobook from downloading in full before
 * the first second plays: the media-element probe below has to fetch whole
 * files on a server that ignores Range, so a 12-part book cost 284 MB just to
 * build its timeline. Every field needed is in the first few KB (#6224).
 *
 * Bails rather than buffering whenever it cannot bound what it reads -- a
 * server that ignores our Range and hands back a whole 30 MB track is exactly
 * the case this exists to avoid.
 */
export const probeAudioDurationFromHead = async (
  url: string,
  auth: OpdsAudioAuth,
  mimeType?: string,
  native = false,
): Promise<number> => {
  // A length opens the player, so a format nothing here can decode (OGG on
  // older Apple systems) must not get one: the whole file would be fetched,
  // only to fail.
  const format = getAudioFormat({ href: url, type: mimeType });
  if (!native && !canDecode(format)) return NaN;

  const first = await readRange(url, auth, 0, HEAD_PROBE_BYTES);
  if (!first) return NaN;

  const contained = await readContainerDuration(first, (start, length) =>
    readRange(url, auth, start, length),
  );
  if (Number.isFinite(contained)) return contained;

  // Any bytes can look like an MP3 frame header, so only a track that may be
  // MP3 is read as one (#9299).
  if (format !== '' && format !== 'mp3') return NaN;

  const direct = parseMp3Duration(first.bytes, first.total);
  if (Number.isFinite(direct) && direct > 0) return direct;

  // An ID3v2 tag bigger than the window -- embedded cover art routinely is --
  // leaves no frame header in what we read. The tag declares its own length in
  // its first 10 bytes, so a second bounded read lands on the audio itself
  // rather than falling through to the media element, which would fetch the
  // whole track.
  const tagSize = id3TagSize(first.bytes);
  if (tagSize <= first.bytes.length) return NaN;
  const second = await readRange(url, auth, tagSize, HEAD_PROBE_BYTES);
  if (!second) return NaN;
  // The byte total is the file's, so the frame scan must be told where in the
  // file this buffer starts; audio bytes are everything after the tag.
  return parseMp3Duration(second.bytes, second.total - tagSize);
};

/**
 * Read a track's duration by loading only its metadata.
 *
 * This is the piece OPDS cannot tell us, and the reason the proxy relays Range:
 * with range support the element fetches just the header, so probing an
 * 18-file audiobook costs a few KB. Against a server that ignores Range it
 * still works, but pays for the whole file -- hence the timeout and the
 * per-track NaN that buildOpdsAudioTracks knows how to drop.
 */
export const probeAudioDuration = (url: string): Promise<number> =>
  new Promise((resolve) => {
    const audio = new Audio();
    let settled = false;
    const finish = (value: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.removeAttribute('src');
      audio.load(); // cancel any in-flight request
      resolve(value);
    };
    const timer = setTimeout(() => finish(NaN), PROBE_TIMEOUT_MS);
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => finish(audio.duration));
    audio.addEventListener('error', () => finish(NaN));
    audio.src = url;
  });

/**
 * Probe every track. Sequential on purpose: a parallel probe of a many-file
 * audiobook opens one connection per file, which on a server without Range
 * means downloading the entire book at once.
 */
export const probeAudioDurations = async (
  urls: string[],
  sources?: { href: string; auth: OpdsAudioAuth; mimeType?: string; native?: boolean }[],
): Promise<number[]> => {
  const durations: number[] = [];
  for (let i = 0; i < urls.length; i++) {
    // Cheap path first: a few KB off the catalog rather than the whole track.
    const source = sources?.[i];
    const fromHead = source
      ? await probeAudioDurationFromHead(source.href, source.auth, source.mimeType, source.native)
      : NaN;
    if (Number.isFinite(fromHead) && fromHead > 0) {
      durations.push(fromHead);
      continue;
    }
    // The media element cannot send credentials, so on an authenticated
    // catalog this fallback is not a fallback: the server answers 401 and the
    // WebView pops its own Basic-auth dialog, asking for what the user already
    // gave us (#6224). Report the duration as unknown instead.
    durations.push(
      source && needsAudioAuth(source.auth) ? NaN : await probeAudioDuration(urls[i]!),
    );
  }
  return durations;
};
