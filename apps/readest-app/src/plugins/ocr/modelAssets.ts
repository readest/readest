// The detector and line readers share a pinned revision. Its NOTICE names the source of each.
export const MODELS_URL =
  'https://huggingface.co/WhiteHades/manga-ocr-browser/resolve/bc261c022e06abc9ebeb9fb9b1503cb82b6e6c2b';

export interface ModelAsset {
  url: string;
  /** The SHA-256 of the file, once unpacked. */
  sha256: string;
  /** The size of the file, once unpacked. */
  bytes: number;
  gzip?: boolean;
}

export interface ModelLoadOptions {
  signal?: AbortSignal;
  /** The bytes read so far, once unpacked. */
  onProgress?: (loaded: number) => void;
}

const MODEL_CACHE = 'readest-ocr-models';

/** Reads the model into one buffer of its known size, unpacking it as it arrives. */
const readModel = async (
  response: Response,
  { sha256, bytes, gzip }: ModelAsset,
  { signal, onProgress }: ModelLoadOptions,
): Promise<ArrayBuffer> => {
  let stream: ReadableStream<Uint8Array<ArrayBuffer>> = response.body!;
  if (gzip) stream = stream.pipeThrough(new DecompressionStream('gzip'));
  const data = new Uint8Array(bytes);
  let loaded = 0;
  for (const reader = stream.getReader(); ; ) {
    const { done, value } = await reader.read();
    signal?.throwIfAborted();
    if (done) break;
    if (loaded + value.byteLength > bytes) {
      void reader.cancel().catch(() => undefined);
      throw new Error(`Model is larger than ${bytes} bytes`);
    }
    data.set(value, loaded);
    loaded += value.byteLength;
    onProgress?.(loaded);
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  signal?.throwIfAborted();
  const actual = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (loaded !== bytes || actual !== sha256) {
    throw new Error('Model checksum does not match the pinned SHA-256');
  }
  return data.buffer;
};

export const loadModelAsset = async (
  asset: ModelAsset,
  options: ModelLoadOptions = {},
): Promise<ArrayBuffer> => {
  options.signal?.throwIfAborted();
  const { url } = asset;
  let storage: CacheStorage | undefined;
  try {
    // Accessing caches itself can throw when the browser blocks site storage.
    const available = globalThis.caches;
    const kept = await available?.match(url, { cacheName: MODEL_CACHE });
    storage = available;
    if (kept) return await readModel(kept, asset, options);
  } catch {
    // A damaged copy or unavailable cache must not prevent an online read.
    options.signal?.throwIfAborted();
  }

  // Page turns share this download. Retry once on a stall or temporary server failure.
  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    const download = new AbortController();
    const cancel = () => download.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', cancel);
    const timeout = new DOMException('Model download stalled', 'TimeoutError');
    const watch = () => setTimeout(() => download.abort(timeout), 15_000);
    let timer = watch();
    try {
      const response = await fetch(url, {
        cache: storage ? 'no-store' : 'force-cache',
        credentials: 'omit',
        signal: download.signal,
      });
      const transient = [408, 502, 503, 504].includes(response.status);
      if (!attempt && transient && !response.headers.has('Retry-After')) {
        download.abort();
        continue;
      }
      if (!response.ok) throw new Error(`Model download failed with HTTP ${response.status}`);
      const copy = storage && response.clone();
      const data = await readModel(response, asset, {
        signal: download.signal,
        onProgress: (loaded) => {
          clearTimeout(timer);
          timer = watch();
          options.onProgress?.(loaded);
        },
      });
      // Closing the book can stop the worker as soon as it returns its first result.
      if (copy && storage) {
        await storage
          .open(MODEL_CACHE)
          .then((cache) => cache.put(url, copy))
          .catch((error) => console.warn('Model was not kept', error));
      }
      return data;
    } catch (error) {
      download.abort(error);
      if (attempt || download.signal.reason !== timeout) throw download.signal.reason;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
    }
  }
};
