// A ZIP or CBZ acquisition read in place (#8130). The reader fetches the
// archive's directory and the pages it shows by HTTP Range, so the first page
// opens before the whole file arrives. The book row carries
// `opdsarchive://<encoded data>` as its url, the way a PSE stream carries
// `pse://`, so every open can find the catalog's credentials again.
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { withOriginSuppressed } from '@/app/opds/utils/opdsReq';
import { isTauriAppPlatform } from '@/services/environment';
import { REL, type OPDSPublication } from '@/types/opds';
import { tlsFetch } from '@/utils/tls';
import { resolveOpdsAudioAuth, trackAllowsSelfSignedCert, trackHeaders } from './audioStream';
import { getFormatName, isAudioLink } from './formats';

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

export const findStreamableOpdsArchive = (
  links: OPDSPublication['links'],
  resolve: (href: string) => string,
): string | undefined => {
  for (const link of links) {
    const rels = Array.isArray(link.rel) ? link.rel : [link.rel];
    if (!rels.some((rel) => rel === REL.ACQ || rel === `${REL.ACQ}/open-access`)) continue;
    if (
      !link.href ||
      link.properties?.indirectAcquisition?.length ||
      isAudioLink(link) ||
      !['cbz', 'zip'].includes(getFormatName(link))
    ) {
      continue;
    }
    const url = resolve(link.href);
    if (canStreamOpdsArchive(url)) return url;
  }
  return undefined;
};

const matchesContentRange = (range: string, contentRange: string | null): boolean => {
  const requested = /^bytes=(\d*)-(\d*)$/i.exec(range);
  const received = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(contentRange ?? '');
  if (!requested || !received) return false;

  const [, first, last] = requested;
  const start = Number(received[1]);
  const end = Number(received[2]);
  const size = Number(received[3]);
  if (!Number.isSafeInteger(size) || start > end || end >= size) return false;

  if (first === '') {
    const length = Number(last);
    return length > 0 && start === Math.max(0, size - length) && end === size - 1;
  }
  return (
    start === Number(first) && end === Math.min(last === '' ? size - 1 : Number(last), size - 1)
  );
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
    const res = isTauriAppPlatform()
      ? await tlsFetch(
          tauriFetch,
          url,
          { ...init, headers },
          trackAllowsSelfSignedCert(url, resolved),
        )
      : await window.fetch(url, {
          ...init,
          headers,
          mode: 'same-origin',
          credentials: 'omit',
          cache: 'no-store',
        });
    if (
      range &&
      (res.status !== 206 || !matchesContentRange(range, res.headers.get('Content-Range')))
    ) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(
        res.status === 206
          ? 'The server returned an invalid Content-Range'
          : `The server did not return a byte range (${res.status})`,
      );
    }
    return res;
  };
};
