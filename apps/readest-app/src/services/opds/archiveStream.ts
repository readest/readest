// A ZIP or CBZ acquisition read in place (#8130). The reader fetches the
// archive's directory and the pages it shows by HTTP Range, so the first page
// opens before the whole file arrives. The book row carries
// `opdsarchive://<encoded data>` as its url, the way a PSE stream carries
// `pse://`, so every open can find the catalog's credentials again.
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { withOriginSuppressed } from '@/app/opds/utils/opdsReq';
import { isTauriAppPlatform } from '@/services/environment';
import { tlsFetch } from '@/utils/tls';
import { resolveOpdsAudioAuth, trackAllowsSelfSignedCert, trackHeaders } from './audioStream';

export const OPDS_ARCHIVE_SCHEME = 'opdsarchive://';

export interface OpdsArchiveData {
  url: string;
  catalogId: string;
}

export const isOpdsArchiveUrl = (url: string): boolean => url.startsWith(OPDS_ARCHIVE_SCHEME);

export const buildOpdsArchiveUrl = (data: OpdsArchiveData): string =>
  OPDS_ARCHIVE_SCHEME + encodeURIComponent(JSON.stringify(data));

export const parseOpdsArchiveUrl = (url: string): OpdsArchiveData =>
  JSON.parse(decodeURIComponent(url.slice(OPDS_ARCHIVE_SCHEME.length)));

/**
 * The app reaches any catalog. The web app reaches only its own origin: another
 * would need CORS, and the archive is not relayed through Readest's proxy.
 */
export const canStreamOpdsArchive = (url: string): boolean => {
  try {
    const { protocol, origin } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') return false;
    return isTauriAppPlatform() || origin === globalThis.location?.origin;
  } catch {
    return false;
  }
};

/**
 * Fetches the archive the way an audiobook track is fetched: the catalog's
 * credentials go to the catalog's own origin only. A server that answers a
 * Range with the whole file is refused, since every page read would download
 * the archive again.
 */
export const createOpdsArchiveFetcher = ({ url, catalogId }: OpdsArchiveData): typeof fetch => {
  let auth: ReturnType<typeof resolveOpdsAudioAuth> | undefined;
  return async (_input, init) => {
    auth ??= resolveOpdsAudioAuth(catalogId, url);
    const resolved = await auth;
    const range = new Headers(init?.headers).get('Range');
    const headers = withOriginSuppressed({
      ...trackHeaders(url, resolved),
      ...(range ? { Range: range } : {}),
    });
    const doFetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
    const res = await tlsFetch(
      doFetch,
      url,
      { ...init, headers },
      trackAllowsSelfSignedCert(url, resolved),
    );
    if (range && res.status !== 206) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`The server did not return a byte range (${res.status})`);
    }
    return res;
  };
};
