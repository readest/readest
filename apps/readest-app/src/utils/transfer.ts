import { invoke, Channel } from '@tauri-apps/api/core';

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

export const fetchWebDownload = async (
  downloadUrl: string,
  headers?: HeadersInit,
  options?: Pick<RequestInit, 'mode' | 'credentials' | 'signal'>,
): Promise<Response> => {
  // The caller keeps the file, so the service worker shouldn't store a copy.
  const response = await fetch(downloadUrl, {
    method: 'GET',
    headers: headers ? headers : undefined,
    cache: 'no-store',
    ...options,
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error(UploadFileError.Unauthorized);
    }
    throw new Error(UploadFileError.DownloadFailed);
  }
  return response;
};

export const readWebDownload = async (
  response: Response,
  write: (chunk: Uint8Array<ArrayBuffer>) => void | Promise<void>,
  onProgress?: ProgressHandler,
  offset = 0,
  expectedSize?: number,
) => {
  const contentLength =
    response.headers.get('Content-Length') || response.headers.get('X-Content-Length');
  // R2/S3 signed URLs frequently don't expose Content-Length over CORS, so
  // missing length is common in the wild. Fall back to indeterminate
  // progress (total=0) instead of failing the download. UI callers already
  // guard `total === 0` to skip percentage updates.
  const totalSize = expectedSize ?? parseInt(contentLength || '0', 10);
  let receivedSize = offset;
  const reader = response.body!.getReader();
  const startTime = Date.now();
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
      try {
        chunk = await reader.read();
      } catch (error) {
        return { receivedSize, interrupted: { error } };
      }
      if (chunk.done) break;
      const nextSize = receivedSize + chunk.value.byteLength;
      if (expectedSize !== undefined && nextSize > expectedSize) {
        await reader.cancel().catch(() => undefined);
        throw new Error(UploadFileError.DownloadFailed);
      }
      try {
        await write(chunk.value);
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      }
      receivedSize = nextSize;
      onProgress?.({
        progress: receivedSize,
        total: totalSize,
        transferSpeed: (receivedSize - offset) / ((Date.now() - startTime) / 1000),
      });
    }
  } finally {
    reader.releaseLock();
  }
  return {
    receivedSize,
    interrupted:
      expectedSize !== undefined && receivedSize !== expectedSize
        ? { error: new Error(UploadFileError.DownloadFailed) }
        : undefined,
  };
};

export const webDownload = async (
  downloadUrl: string,
  onProgress?: ProgressHandler,
  headers?: Record<string, string>,
  options?: Pick<RequestInit, 'mode' | 'credentials' | 'signal'>,
) => {
  const response = await fetchWebDownload(downloadUrl, headers, options);
  const chunks: BlobPart[] = [];
  const { interrupted } = await readWebDownload(
    response,
    (chunk) => {
      chunks.push(chunk);
    },
    onProgress,
  );
  if (interrupted) throw interrupted.error;
  return { headers: Object.fromEntries(response.headers), blob: new Blob(chunks) };
};

export const tauriUpload = async (
  url: string,
  filePath: string,
  method: UploadMethod,
  progressHandler?: ProgressHandler,
  headers?: Map<string, string>,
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
    onProgress,
  });
};

export const tauriDownload = async (
  url: string,
  filePath: string,
  progressHandler?: ProgressHandler,
  headers?: Record<string, string>,
  body?: string,
  singleThreaded?: boolean,
  skipSslVerification?: boolean,
): Promise<Record<string, string>> => {
  const ids = new Uint32Array(1);
  window.crypto.getRandomValues(ids);
  const id = ids[0];

  const onProgress = new Channel<ProgressPayload>();
  if (progressHandler) {
    onProgress.onmessage = progressHandler;
  }

  const responseHeaders = await invoke<Record<string, string>>('download_file', {
    id,
    url,
    filePath,
    headers: headers ?? {},
    onProgress,
    body,
    singleThreaded,
    skipSslVerification,
  });
  return responseHeaders;
};
