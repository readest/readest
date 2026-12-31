import { invoke, Channel } from '@tauri-apps/api/core';
import { removeEntryWhenUnlocked } from './opfs';

export type UploadMethod = 'POST' | 'PUT';

export const enum UploadFileError {
  Unauthorized = 'Unauthorized access',
  DownloadFailed = 'File download failed',
}

export interface ProgressPayload {
  progress: number;
  total: number;
  transferSpeed: number;
}

export type ProgressHandler = (progress: ProgressPayload) => void;

/**
 * Percentage sentinel for "running, but the byte total is unknown". Chunked
 * responses, buffered fallbacks and queued-but-not-started transfers have no
 * total to divide by; reporting 0 there renders as a frozen 0%, so progress
 * surfaces render this as an indeterminate state instead.
 */
export const INDETERMINATE_PROGRESS = -1;

/** Bytes to a 0-100 percentage, or {@link INDETERMINATE_PROGRESS}. */
export const toProgressPercent = (progress: ProgressPayload): number =>
  progress.total > 0 ? (progress.progress / progress.total) * 100 : INDETERMINATE_PROGRESS;

export interface ProgressThrottle {
  /** Record a progress payload, emitting at most once per interval. */
  push: (progress: ProgressPayload) => void;
  /** Emit any pending payload immediately (e.g. when the transfer finishes). */
  flush: () => void;
  /** Drop any pending payload and clear the trailing timer. */
  cancel: () => void;
}

/**
 * Coalesce high-frequency progress emissions to at most one per `intervalMs`
 * (leading + trailing edges). Web and native download streams call onProgress
 * once per chunk, often as a dense microtask burst for already-buffered sources
 * (`while (true) { await reader.read(); onProgress(...) }`), and `transferSpeed`
 * is recomputed from wall-clock time on every call. Emitting each one churns the
 * transfer store per chunk and sustains a synchronous React update storm past
 * the nested-update limit (Sentry READEST-2). Throttling caps store writes and
 * defers the trailing emit to a macrotask, so the render fan-out cannot loop.
 */
export const createProgressThrottle = (
  emit: (progress: ProgressPayload) => void,
  intervalMs: number,
): ProgressThrottle => {
  let lastEmit = Number.NEGATIVE_INFINITY;
  let pending: ProgressPayload | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const fire = () => {
    timer = null;
    if (!pending) return;
    const payload = pending;
    pending = null;
    lastEmit = Date.now();
    emit(payload);
  };

  return {
    push: (progress) => {
      pending = progress;
      const elapsed = Date.now() - lastEmit;
      if (elapsed >= intervalMs) {
        fire();
      } else if (timer === null) {
        timer = setTimeout(fire, intervalMs - elapsed);
      }
    },
    flush: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      fire();
    },
    cancel: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
    },
  };
};

export const webUpload = (file: File, uploadUrl: string, onProgress?: ProgressHandler) => {
  return new Promise<void>((resolve, reject) => {
    const startTime = Date.now();
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);

    xhr.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable) {
        onProgress({
          progress: event.loaded,
          total: event.total,
          transferSpeed: event.loaded / ((Date.now() - startTime) / 1000),
        });
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Upload failed with status ${xhr.status}`));
      }
    };

    xhr.onerror = () => reject(new Error('Upload failed'));

    xhr.send(file);
  });
};

/** Where a web download's bytes go while it runs. */
interface DownloadSink {
  write: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>;
  /** Drop everything written, for a response that starts the file over. */
  reset: () => Promise<void>;
  finish: () => Promise<Blob>;
  /** Free the bytes. The blob from finish() can't be read after this. */
  dispose: () => Promise<void>;
}

const createMemorySink = (): DownloadSink => {
  let chunks: Uint8Array<ArrayBuffer>[] = [];
  return {
    write: async (chunk) => void chunks.push(chunk),
    reset: async () => void (chunks = []),
    finish: async () => {
      const blob = new Blob(chunks);
      chunks = [];
      return blob;
    },
    dispose: async () => void (chunks = []),
  };
};

const TEMP_DOWNLOADS_DIR = 'downloads';
// No download still running, or still being imported, is a day old, so a
// file this old was left by a closed or crashed tab.
const STALE_TEMP_DOWNLOAD_MS = 24 * 60 * 60 * 1000;

const removeStaleTempDownloads = async (dir: FileSystemDirectoryHandle) => {
  // The async-iteration members are missing from the DOM lib typings.
  const iterable = dir as unknown as {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  };
  const stale: string[] = [];
  for await (const [name, handle] of iterable.entries()) {
    if (handle.kind !== 'file') continue;
    const file = await (handle as FileSystemFileHandle).getFile();
    if (Date.now() - file.lastModified > STALE_TEMP_DOWNLOAD_MS) stale.push(name);
  }
  for (const name of stale) await dir.removeEntry(name);
};

// A file in the origin private file system, so a large book isn't held in
// memory while it downloads (#8128). Null where the browser can't write one
// (no OPFS, or no createWritable as in Safari before 26).
const createTempFileSink = async (): Promise<DownloadSink | null> => {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(TEMP_DOWNLOADS_DIR, { create: true });
    await removeStaleTempDownloads(dir).catch(() => {});
    const name = crypto.randomUUID();
    const handle = await dir.getFileHandle(name, { create: true });
    if (!('createWritable' in handle)) {
      await dir.removeEntry(name);
      return null;
    }
    const writable = await handle.createWritable();
    let closed = false;
    return {
      write: (chunk) => writable.write(chunk),
      reset: () => writable.truncate(0),
      finish: async () => {
        await writable.close();
        closed = true;
        return handle.getFile();
      },
      dispose: async () => {
        if (!closed) await writable.abort().catch(() => {});
        await removeEntryWhenUnlocked(dir, name);
      },
    };
  } catch (error) {
    console.warn('Temporary download file unavailable, downloading into memory:', error);
    return null;
  }
};

/**
 * A validator that names this exact version of the file, for If-Range. A weak
 * ETag can't be used there. Null when the body was content-encoded: fetch hands
 * over decoded bytes, while a range would count encoded ones.
 */
const getResumeValidator = (response: Response): string | null => {
  const encoding = response.headers.get('Content-Encoding');
  if (encoding && encoding !== 'identity') return null;
  const etag = response.headers.get('ETag');
  if (etag) return etag.startsWith('W/') ? null : etag;
  return response.headers.get('Last-Modified');
};

/** Whether a 206 is the rest of the same file, from `offset` to the end. */
const isRestOfFile = (response: Response, offset: number, total: number, validator: string) => {
  const etag = response.headers.get('ETag');
  if (etag && etag !== validator && validator.startsWith('"')) return false;
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
  if (!match) return false;
  const [start, end, size] = match.slice(1).map(Number) as [number, number, number];
  return start === offset && end === size - 1 && (!total || size === total);
};

const MAX_RESUME_ATTEMPTS = 3;
const RESUME_DELAY_MS = 1000;

/**
 * Downloads to a temporary file where the browser allows it, otherwise into
 * memory. After a lost connection it asks for the rest of the file, but only
 * when an ETag or Last-Modified identifies the version already received. Call
 * `dispose` once done with `blob` to remove the temporary file.
 */
export const webDownload = async (
  downloadUrl: string,
  onProgress?: ProgressHandler,
  headers?: Record<string, string>,
  signal?: AbortSignal,
) => {
  const sink = (await createTempFileSink()) ?? createMemorySink();
  try {
    let responseHeaders: Record<string, string> = {};
    let totalSize = 0;
    let validator: string | null = null;
    let receivedSize = 0;
    const startTime = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const resuming = receivedSize > 0 && validator !== null;
        // The caller keeps the file, so the service worker shouldn't store a copy.
        const response = await fetch(downloadUrl, {
          method: 'GET',
          headers: resuming
            ? { ...headers, Range: `bytes=${receivedSize}-`, 'If-Range': validator! }
            : headers,
          cache: 'no-store',
          signal,
        });
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            throw new Error(UploadFileError.Unauthorized);
          }
          throw new Error(UploadFileError.DownloadFailed);
        }
        if (resuming && response.status === 206) {
          if (!isRestOfFile(response, receivedSize, totalSize, validator!)) {
            throw new Error(UploadFileError.DownloadFailed);
          }
        } else {
          // A whole file: the first response, or the server sent the file again
          // because it changed or ignores ranges.
          await sink.reset();
          receivedSize = 0;
          responseHeaders = Object.fromEntries(response.headers.entries());
          const contentLength =
            response.headers.get('Content-Length') || response.headers.get('X-Content-Length');
          // R2/S3 signed URLs frequently don't expose Content-Length over CORS, so
          // missing length is common in the wild. Fall back to indeterminate
          // progress (total=0) instead of failing the download. UI callers already
          // guard `total === 0` to skip percentage updates.
          totalSize = parseInt(contentLength || '0', 10);
          validator = getResumeValidator(response);
        }

        const reader = response.body!.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          await sink.write(value);
          receivedSize += value.length;

          if (onProgress) {
            onProgress({
              progress: receivedSize,
              total: totalSize,
              transferSpeed: receivedSize / ((Date.now() - startTime) / 1000),
            });
          }
        }
        // WebKit ends a body cut off by a dropped connection as if it were
        // whole. With a validator no Content-Encoding was declared, so the
        // declared length is the file's size and a shorter body was cut off.
        if (validator && receivedSize < totalSize) throw new TypeError('Incomplete download');
        break;
      } catch (error) {
        // fetch and the body reader fail with a TypeError when the network does.
        if (!(error instanceof TypeError) || !validator || attempt >= MAX_RESUME_ATTEMPTS) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, RESUME_DELAY_MS * (attempt + 1)));
      }
    }

    return { headers: responseHeaders, blob: await sink.finish(), dispose: sink.dispose };
  } catch (error) {
    await sink.dispose();
    throw error;
  }
};

export const tauriUpload = async (
  url: string,
  filePath: string,
  method: UploadMethod,
  progressHandler?: ProgressHandler,
  headers?: Map<string, string> | Record<string, string>,
  /** Send only `length` bytes from `offset` instead of the whole file. */
  range?: { offset: number; length: number },
  /** What a multipart form has before and after the file. */
  form?: { head: string; tail: string; skipSslVerification: boolean },
): Promise<string> => {
  const ids = new Uint32Array(1);
  window.crypto.getRandomValues(ids);
  const id = ids[0];

  const onProgress = new Channel<ProgressPayload>();
  if (progressHandler) {
    onProgress.onmessage = progressHandler;
  }

  return await invoke('upload_file', {
    id,
    url,
    filePath,
    method,
    headers: headers ?? {},
    offset: range?.offset,
    length: range?.length,
    form,
    onProgress,
  });
};

/** A download the server refused for its sign-in (see download_file). */
export const isUnauthorizedDownload = (error: unknown): boolean =>
  String(error instanceof Error ? error.message : error).includes('status code 401');

export const tauriDownload = async (
  url: string,
  filePath: string,
  progressHandler?: ProgressHandler,
  headers?: Record<string, string>,
  body?: string,
  singleThreaded?: boolean,
  skipSslVerification?: boolean,
  signal?: AbortSignal,
): Promise<Record<string, string>> => {
  signal?.throwIfAborted();
  const ids = new Uint32Array(1);
  window.crypto.getRandomValues(ids);
  const id = ids[0];

  const onProgress = new Channel<ProgressPayload>();
  if (progressHandler) {
    onProgress.onmessage = progressHandler;
  }

  const cancel = () => void invoke('cancel_download', { id }).catch(() => {});
  signal?.addEventListener('abort', cancel);
  try {
    return await invoke<Record<string, string>>('download_file', {
      id,
      url,
      filePath,
      headers: headers ?? {},
      onProgress,
      body,
      singleThreaded,
      skipSslVerification,
    });
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
};
