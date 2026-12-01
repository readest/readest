import { DocumentLoader } from '@/libs/document';
import { createSerialRunner } from '@/utils/concurrency';
import { RemoteFile } from '@/utils/file';
import { getURLFilename } from '@/utils/path';
import { canStreamOpdsArchive, createOpdsArchiveFetcher } from './archiveStream';

const runThumbnail = createSerialRunner();
const MAX_THUMBNAIL_TRANSFER = 4 * 1024 * 1024;
const MAX_THUMBNAIL_ENTRY = 8 * 1024 * 1024;
const THUMBNAIL_TIMEOUT = 15_000;

const archiveVersion = (headers: Headers) => {
  const tag = headers.get('ETag');
  if (tag) return /^"[^"]*"$/.test(tag) ? tag : null;
  const modified = headers.get('Last-Modified');
  const date = headers.get('Date');
  // A Last-Modified date can be strong only if it predates Date by at least a minute.
  return modified && date && Date.parse(date) - Date.parse(modified) >= 60_000 ? modified : null;
};

export const readOpdsArchiveThumbnail = (
  url: string,
  catalogId: string,
  signal: AbortSignal,
): Promise<Blob | null> =>
  runThumbnail(async () => {
    if (!canStreamOpdsArchive(url)) return null;
    signal.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeout = setTimeout(abort, THUMBNAIL_TIMEOUT);
    signal.addEventListener('abort', abort, { once: true });
    let remaining = MAX_THUMBNAIL_TRANSFER;
    let version: { tag: string; url: string; size: string } | undefined;
    const fetchArchive = createOpdsArchiveFetcher({ url, catalogId });
    const file = new RemoteFile(url, getURLFilename(url), '', Date.now(), async (input, init) => {
      controller.signal.throwIfAborted();
      const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range') ?? '');
      if (!range) throw new Error('Missing thumbnail range');
      remaining -= Number(range[2]) - Number(range[1]) + 1;
      if (remaining < 0) throw new Error('Archive exceeds the thumbnail transfer limit');

      const response = await fetchArchive(input, { ...init, signal: controller.signal });
      const tag = archiveVersion(response.headers);
      const received = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(
        response.headers.get('Content-Range') ?? '',
      );
      const encoding = response.headers.get('Content-Encoding');
      const reader = response.body?.getReader();
      try {
        if (!reader || !received || !tag || (encoding && encoding.toLowerCase() !== 'identity')) {
          throw new Error('The thumbnail needs ranges from one archive version');
        }
        const size = received[3]!;
        if (
          version &&
          (version.tag !== tag || version.url !== response.url || version.size !== size)
        ) {
          throw new Error('The archive changed while reading the thumbnail');
        }
        version = { tag, url: response.url, size };
        const bytes = new Uint8Array(Number(received[2]) - Number(received[1]) + 1);
        let offset = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes.set(chunk.value, offset);
          offset += chunk.value.length;
        }
        if (offset !== bytes.length) throw new Error('Incomplete archive range');
        return new Response(bytes, { status: response.status, headers: response.headers });
      } catch (error) {
        await reader?.cancel().catch(() => undefined);
        throw error;
      } finally {
        reader?.releaseLock();
      }
    });
    try {
      await file._open_with_range();
      const { book, format } = await new DocumentLoader(file, {
        zipEntrySizeLimit: MAX_THUMBNAIL_ENTRY,
      }).open();
      try {
        return format === 'CBZ' ? await book.getCover() : null;
      } finally {
        await book.destroy?.();
      }
    } finally {
      signal.removeEventListener('abort', abort);
      clearTimeout(timeout);
      controller.abort();
      await file.close();
    }
  }).catch(() => null);
