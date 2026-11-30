import { getOpdsArchiveSource } from './archiveSource';
import { DocumentLoader, type BookDoc } from '@/libs/document';
import type { Book } from '@/types/book';
import { RemoteFile } from '@/utils/file';
import { uniqueId } from '@/utils/misc';
import { getURLFilename } from '@/utils/path';

export class UnsupportedOPDSArchiveError extends Error {}

const readValidator = (headers: Headers) => {
  const etag = headers.get('ETag');
  if (etag !== null) {
    return /^"[!#-~\x80-\xff]*"$/.test(etag) ? { name: 'ETag', value: etag } : undefined;
  }
  const modified = headers.get('Last-Modified');
  const date = headers.get('Date');
  // RFC 9110 section 8.8.2.2 permits a client to treat this timestamp as strong.
  if (modified && date && Date.parse(date) - Date.parse(modified) >= 60_000) {
    return { name: 'Last-Modified', value: modified };
  }
  return undefined;
};

const exactBody = async (response: Response, length: number) => {
  if (!response.body) throw new Error('Missing OPDS archive range');
  const reader = response.body.getReader();
  const buffer = new Uint8Array(length);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > length) throw new Error('Invalid OPDS archive range length');
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== length) throw new Error('Incomplete OPDS archive range');
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return buffer;
};

export const createOPDSArchiveRangeFetcher = (
  url: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): typeof fetch => {
  const target = new URL(url);
  target.hash = '';
  let validator: ReturnType<typeof readValidator>;
  let total: number | undefined;
  let failure: unknown;
  return async (_input, init) => {
    if (failure) throw failure;
    signal?.throwIfAborted();
    const headers = new Headers(init?.headers);
    const requested = /^bytes=(\d+)-(\d+)$/.exec(headers.get('Range') ?? '');
    if (!requested) throw new Error('Missing OPDS archive range request');
    if (validator) headers.set('If-Range', validator.value);

    let response: Response | undefined;
    try {
      response = await fetcher(target.href, { ...init, headers, signal });
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('Content-Range') ?? '');
      const start = Number(range?.[1]);
      const end = Number(range?.[2]);
      const size = Number(range?.[3]);
      const encoding = response.headers.get('Content-Encoding')?.toLowerCase();
      const selected = validator ?? readValidator(response.headers);
      const reportedValidator = selected ? response.headers.get(selected.name) : null;
      const omittedTimestamp = validator?.name === 'Last-Modified' && reportedValidator === null;
      if (![200, 206, 416].includes(response.status)) {
        throw new Error(`OPDS archive request failed (${response.status})`);
      }
      if (
        response.status !== 206 ||
        response.redirected ||
        (response.url && response.url !== target.href) ||
        !selected ||
        (reportedValidator !== selected.value && !omittedTimestamp) ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        (total !== undefined && size !== total) ||
        start !== Number(requested[1]) ||
        start > end ||
        end !== Math.min(Number(requested[2]), size - 1) ||
        (encoding && encoding !== 'identity') ||
        response.headers.get('Content-Type')?.toLowerCase().startsWith('multipart/byteranges')
      ) {
        failure = new UnsupportedOPDSArchiveError(
          'The server did not return a range of the same archive',
        );
        throw failure;
      }
      const buffer = await exactBody(response, end - start + 1);
      if (failure) throw failure;
      validator = selected;
      total = size;
      return new Response(buffer, { status: 206, headers: response.headers });
    } catch (error) {
      await response?.body?.cancel().catch(() => undefined);
      throw error;
    }
  };
};

export const openOPDSArchive = async (
  url: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<{ file: RemoteFile; doc: BookDoc }> => {
  const rangeFetcher = createOPDSArchiveRangeFetcher(url, fetcher, signal);
  const file = new RemoteFile(url, getURLFilename(url), '', Date.now(), rangeFetcher);
  try {
    // Use a bounded GET probe: a successful HEAD cannot establish range support.
    await file._open_with_range();
    const { book: doc, format } = await new DocumentLoader(file, {
      widePages: { known: [] },
    }).open();
    if (format !== 'CBZ' || !doc.sections.length) {
      await doc.destroy?.();
      throw new UnsupportedOPDSArchiveError('The OPDS acquisition is not an image archive');
    }
    return { file, doc };
  } catch (error) {
    await file.close();
    throw error;
  }
};

export interface OPDSArchivePreview {
  book: Book;
  file: RemoteFile;
  doc: BookDoc;
  close: () => Promise<void>;
}

export const prepareOPDSArchivePreview = async (
  url: string,
  fetcher: typeof fetch,
  metadata: { title?: string; author?: string; coverUrl?: string },
  controller: AbortController,
): Promise<OPDSArchivePreview> => {
  const { file, doc } = await openOPDSArchive(url, fetcher, controller.signal);
  let coverUrl: string | undefined;
  const close = async () => {
    controller.abort();
    if (coverUrl) URL.revokeObjectURL(coverUrl);
    await file.close();
    await doc.destroy?.();
  };
  try {
    const cover = metadata.coverUrl ? null : await doc.getCover();
    coverUrl = cover ? URL.createObjectURL(cover) : undefined;
    controller.signal.throwIfAborted();
    const now = Date.now();
    const book: Book = {
      hash: uniqueId(),
      format: 'CBZ',
      title: metadata.title || getURLFilename(url),
      author: metadata.author || '',
      coverImageUrl: metadata.coverUrl || coverUrl,
      createdAt: now,
      updatedAt: now,
    };
    return { book, file, doc, close };
  } catch (error) {
    await close();
    throw error;
  }
};

const previews = new Map<string, OPDSArchivePreview>();

export const registerOPDSArchivePreview = (preview: OPDSArchivePreview) => {
  previews.set(preview.book.hash, preview);
};

export const getOPDSArchivePreview = (id: string) => previews.get(id.split('-')[0]!);

export const closeOPDSArchivePreview = (id: string) => {
  const preview = previews.get(id);
  previews.delete(id);
  return preview?.close();
};

export const isTransientOpdsArchive = (key: string): boolean => {
  const preview = getOPDSArchivePreview(key);
  return !!preview && !getOpdsArchiveSource(preview.book);
};
