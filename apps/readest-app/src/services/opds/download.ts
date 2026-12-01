import { fetchWebDownload, readWebDownload, UploadFileError } from '@/utils/transfer';
import type { ProgressHandler } from '@/utils/transfer';

interface OpdsWebDownloadOptions {
  headers?: HeadersInit;
  request?: Pick<RequestInit, 'mode' | 'credentials' | 'signal'>;
  onProgress?: ProgressHandler;
  allowResume?: boolean;
}

const openTemporaryFile = async () => {
  if (!navigator.storage?.getDirectory) return;

  const name = `readest-opds-${crypto.randomUUID()}.tmp`;
  let directory: FileSystemDirectoryHandle | undefined;
  try {
    directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    const root = directory;
    return { handle, writable, release: () => root.removeEntry(name) };
  } catch {
    await directory?.removeEntry(name).catch(() => undefined);
    return;
  }
};

const hasIdentityEncoding = (response: Response) => {
  const encoding = response.headers.get('Content-Encoding')?.toLowerCase();
  return encoding === 'identity' || (!encoding && response.type !== 'cors');
};

const responseSize = (response: Response): number | undefined => {
  if (!hasIdentityEncoding(response)) return undefined;
  const length = response.headers.get('Content-Length') ?? '';
  const size = Number(length);
  return /^\d+$/.test(length) && Number.isSafeInteger(size) ? size : undefined;
};

const requireFullResponse = async (response: Response) => {
  if (response.status === 200 && !response.headers.has('Content-Range')) return;
  await response.body?.cancel().catch(() => undefined);
  throw new Error(UploadFileError.DownloadFailed);
};

const isAppOrigin = (url: string): boolean => {
  try {
    return new URL(url).origin === globalThis.location?.origin;
  } catch {
    return false;
  }
};

export const downloadOpdsWebFile = async (
  url: string,
  { headers, request, onProgress, allowResume }: OpdsWebDownloadOptions,
): Promise<
  { file: File; headers: Record<string, string>; release: () => Promise<void> } | undefined
> => {
  request?.signal?.throwIfAborted();
  const temporary = await openTemporaryFile();
  if (!temporary) return;

  const { handle, writable, release } = temporary;
  const write = (chunk: Uint8Array<ArrayBuffer>) => writable.write(chunk);
  try {
    request?.signal?.throwIfAborted();
    let response = await fetchWebDownload(url, headers, request);
    await requireFullResponse(response);
    const size = responseSize(response);
    const initial = await readWebDownload(response, write, onProgress, 0, size);
    if (initial.interrupted) {
      request?.signal?.throwIfAborted();
      const offset = initial.receivedSize;
      const etag = response.headers.get('ETag');
      if (
        !allowResume ||
        !isAppOrigin(url) ||
        !isAppOrigin(response.url) ||
        size === undefined ||
        offset === 0 ||
        offset >= size ||
        !etag ||
        !/^"[!#-~\x80-\xff]*"$/.test(etag)
      ) {
        throw initial.interrupted.error;
      }

      const resumeHeaders = new Headers(headers);
      resumeHeaders.set('Range', `bytes=${offset}-`);
      resumeHeaders.set('If-Range', etag);
      const remainder = await fetchWebDownload(url, resumeHeaders, {
        ...request,
        mode: 'same-origin',
      });
      let result;
      if (remainder.status === 206) {
        const length = responseSize(remainder);
        if (
          remainder.url !== response.url ||
          remainder.headers.get('ETag') !== etag ||
          remainder.headers.get('Content-Range')?.toLowerCase() !==
            `bytes ${offset}-${size - 1}/${size}` ||
          !hasIdentityEncoding(remainder) ||
          (remainder.headers.has('Content-Length') && length !== size - offset)
        ) {
          await remainder.body?.cancel().catch(() => undefined);
          throw new Error(UploadFileError.DownloadFailed);
        }
        result = await readWebDownload(remainder, write, onProgress, offset, size);
      } else {
        await requireFullResponse(remainder);
        await writable.truncate(0);
        await writable.seek(0);
        response = remainder;
        result = await readWebDownload(response, write, onProgress, 0, responseSize(response));
      }
      if (result.interrupted) throw result.interrupted.error;
    }
    request?.signal?.throwIfAborted();
    await writable.close();
    const file = await handle.getFile();
    request?.signal?.throwIfAborted();
    return { file, headers: Object.fromEntries(response.headers), release };
  } catch (error) {
    await writable.abort().catch(() => undefined);
    await release().catch(() => undefined);
    throw error;
  }
};
