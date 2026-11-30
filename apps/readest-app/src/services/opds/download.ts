import { UploadFileError, type ProgressHandler } from '@/utils/transfer';

const lockName = 'readest-opds-downloads';
const temporaryName = /^readest-opds-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.tmp$/i;

const reportCleanupError = (error: unknown) => {
  console.warn('OPDS: failed to remove a temporary download:', error);
};

const leaseStorage = async (root: FileSystemDirectoryHandle) => {
  const locks = navigator.locks;
  if (!locks) return () => {};

  const directory = root as FileSystemDirectoryHandle & AsyncIterable<[string, FileSystemHandle]>;
  if (typeof directory[Symbol.asyncIterator] === 'function') {
    // Only clean up interrupted sessions when no tab holds a live download.
    await locks.request(lockName, { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      for await (const [name, handle] of directory) {
        if (handle.kind === 'file' && temporaryName.test(name)) {
          await root.removeEntry(name).catch(reportCleanupError);
        }
      }
    });
  }

  let unlock = () => {};
  const lifetime = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  await new Promise<void>((resolve, reject) => {
    void locks
      .request(lockName, { mode: 'shared' }, () => {
        resolve();
        return lifetime;
      })
      .catch(reject);
  });
  return unlock;
};

const openTemporaryDownload = async () => {
  if (typeof navigator.storage?.getDirectory !== 'function') return undefined;

  let release: (() => Promise<void>) | undefined;
  try {
    const root = await navigator.storage.getDirectory();
    const unlock = await leaseStorage(root);
    const name = `readest-opds-${crypto.randomUUID()}.tmp`;
    release = async () => {
      try {
        await root.removeEntry(name);
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error;
      } finally {
        unlock();
      }
    };
    const handle = await root.getFileHandle(name, { create: true });
    if (typeof handle.createWritable === 'function') {
      return { handle, writable: await handle.createWritable(), release };
    }
  } catch (error) {
    await release?.().catch(reportCleanupError);
    if (
      error instanceof DOMException &&
      ['NotSupportedError', 'SecurityError', 'NotAllowedError', 'UnknownError'].includes(error.name)
    ) {
      return undefined;
    }
    throw error;
  }
  await release?.();
  return undefined;
};

const identityEncoding = (response: Response) => {
  const encoding = response.headers.get('Content-Encoding')?.toLowerCase();
  // A CORS response can hide Content-Encoding even when Fetch decoded the body.
  return encoding === 'identity' || (response.type !== 'cors' && !encoding);
};

const parseLength = (length: string | null) => {
  if (length === null) return undefined;
  const value = Number(length);
  return /^\d+$/.test(length) && Number.isSafeInteger(value) ? value : undefined;
};

const getBodyLength = (response: Response) =>
  identityEncoding(response) ? parseLength(response.headers.get('Content-Length')) : undefined;

const assertFullResponse = (response: Response) => {
  if (response.status === 401 || response.status === 403) {
    throw new Error(UploadFileError.Unauthorized);
  }
  if (response.status !== 200 || response.headers.has('Content-Range')) {
    throw new Error(UploadFileError.DownloadFailed);
  }
};

const writeBody = async (
  response: Response,
  signal: AbortSignal,
  write: (chunk: Uint8Array<ArrayBuffer>) => void | Promise<void>,
  start: number,
  onProgress?: ProgressHandler,
  expected = getBodyLength(response),
) => {
  if (!response.body) throw new Error(UploadFileError.DownloadFailed);

  let received = start;
  const reader = response.body.getReader();
  const progressTotal = expected ?? parseLength(response.headers.get('X-Content-Length')) ?? 0;
  const startedAt = performance.now();
  try {
    while (true) {
      signal.throwIfAborted();
      let chunk: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
      try {
        chunk = await reader.read();
      } catch (cause) {
        signal.throwIfAborted();
        return { received, interrupted: new Error('OPDS download was interrupted', { cause }) };
      }
      if (chunk.done) break;
      const next = received + chunk.value.byteLength;
      if (expected !== undefined && next > expected) throw new Error('Invalid OPDS download size');
      await write(chunk.value);
      received = next;
      onProgress?.({
        progress: received,
        total: received <= progressTotal ? progressTotal : 0,
        transferSpeed: ((received - start) * 1000) / Math.max(1, performance.now() - startedAt),
      });
    }
  } finally {
    reader.releaseLock();
  }
  const interrupted =
    expected !== undefined && received !== expected
      ? new Error('Incomplete OPDS download')
      : undefined;
  return { received, interrupted };
};

const resumeDownload = async (
  url: string,
  options: RequestInit & { signal: AbortSignal },
  initial: Response,
  received: number,
  total: number,
  etag: string,
  writable: FileSystemWritableFileStream,
  onProgress: ProgressHandler | undefined,
  fetcher: typeof fetch,
) => {
  const headers = new Headers(options.headers);
  headers.set('Range', `bytes=${received}-`);
  headers.set('If-Range', etag);
  const response = await fetcher(url, { ...options, cache: 'no-store', headers });
  const write = (chunk: Uint8Array<ArrayBuffer>) => writable.write(chunk);
  if (response.status !== 206) {
    assertFullResponse(response);
    await writable.truncate(0);
    await writable.seek(0);
    const { interrupted } = await writeBody(response, options.signal, write, 0, onProgress);
    if (interrupted) throw interrupted;
    return response;
  }

  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('Content-Range') ?? '');
  const length = getBodyLength(response);
  if (
    !range ||
    Number(range[1]) !== received ||
    Number(range[2]) !== total - 1 ||
    Number(range[3]) !== total ||
    response.headers.get('ETag') !== etag ||
    response.url !== initial.url ||
    !identityEncoding(response) ||
    response.headers.get('Content-Type')?.toLowerCase().startsWith('multipart/byteranges') ||
    (length !== undefined && length !== total - received)
  ) {
    throw new Error('Invalid OPDS download range');
  }
  const { interrupted } = await writeBody(
    response,
    options.signal,
    write,
    received,
    onProgress,
    total,
  );
  if (interrupted) throw interrupted;
  return initial;
};

export const downloadOPDSFile = async (
  url: string,
  request: RequestInit,
  onProgress: ProgressHandler | undefined,
  allowResume: boolean,
  fetcher: typeof fetch = fetch,
): Promise<{ blob: Blob; headers: Record<string, string>; release: () => Promise<void> }> => {
  request.signal?.throwIfAborted();
  const abort = new AbortController();
  request.signal?.addEventListener('abort', () => abort.abort(request.signal?.reason), {
    once: true,
    signal: abort.signal,
  });
  const options = { ...request, signal: abort.signal };
  let temporary: Awaited<ReturnType<typeof openTemporaryDownload>>;
  try {
    temporary = await openTemporaryDownload();
    abort.signal.throwIfAborted();
    let response = await fetcher(url, options);
    assertFullResponse(response);

    const writable = temporary?.writable;
    const chunks: BlobPart[] = [];
    const { received, interrupted } = await writeBody(
      response,
      abort.signal,
      async (chunk) => {
        if (writable) await writable.write(chunk);
        else chunks.push(chunk);
      },
      0,
      onProgress,
    );
    if (interrupted) {
      const total = getBodyLength(response);
      const etag = response.headers.get('ETag');
      if (
        !allowResume ||
        !writable ||
        total === undefined ||
        received === 0 ||
        received >= total ||
        !etag ||
        !/^"[!#-~\x80-\xff]*"$/.test(etag)
      ) {
        throw interrupted;
      }
      response = await resumeDownload(
        url,
        options,
        response,
        received,
        total,
        etag,
        writable,
        onProgress,
        fetcher,
      );
    }

    abort.signal.throwIfAborted();
    const headers = Object.fromEntries(response.headers);
    if (!temporary) return { blob: new Blob(chunks), headers, release: async () => {} };

    await temporary.writable.close();
    const blob = await temporary.handle.getFile();
    abort.signal.throwIfAborted();
    return { blob, headers, release: temporary.release };
  } catch (error) {
    await temporary?.writable.abort().catch(() => undefined);
    await temporary?.release().catch(reportCleanupError);
    throw error;
  } finally {
    abort.abort();
  }
};
