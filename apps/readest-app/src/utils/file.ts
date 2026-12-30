import { FileHandle, open, BaseDirectory, SeekMode } from '@tauri-apps/plugin-fs';
import { getOSPlatform } from './misc';

class DeferredBlob extends Blob {
  #dataPromise: Promise<ArrayBuffer>;
  #type: string;

  constructor(dataPromise: Promise<ArrayBuffer>, type: string) {
    super();
    this.#dataPromise = dataPromise;
    this.#type = type;
  }

  override async arrayBuffer() {
    const data = await this.#dataPromise;
    return data;
  }

  override async text() {
    const data = await this.#dataPromise;
    return new TextDecoder().decode(data);
  }

  override stream() {
    return new ReadableStream({
      start: async (controller) => {
        const data = await this.#dataPromise;
        const reader = new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(data));
            controller.close();
          },
        }).getReader();
        const pump = () =>
          reader.read().then(({ done, value }): Promise<void> => {
            if (done) {
              controller.close();
              return Promise.resolve();
            }
            controller.enqueue(value);
            return pump();
          });
        return pump();
      },
    });
  }

  override get type() {
    return this.#type;
  }
}

// Ranges are half open. A read in progress can already cover the next slice.
class RangeCache {
  #chunks = new Map<number, { end: number; data: Promise<ArrayBuffer> }>();

  constructor(
    private readonly capacity: number,
    private readonly load: (start: number, end: number) => Promise<ArrayBuffer>,
  ) {}

  clear() {
    this.#chunks.clear();
  }

  async read(start: number, end: number, readAheadEnd: number) {
    if (end <= start) return new ArrayBuffer(0);
    for (const [offset, chunk] of this.#chunks) {
      if (start < offset || end > chunk.end) continue;
      this.#chunks.delete(offset);
      this.#chunks.set(offset, chunk);
      const data = await chunk.data;
      // A server can cap a response. Retry from this slice's own offset if needed.
      if (offset + data.byteLength < end) break;
      return data.slice(start - offset, end - offset);
    }

    const from = Math.max(0, start - 1024);
    const chunk = { end: readAheadEnd, data: this.load(from, readAheadEnd) };
    this.#chunks.delete(from);
    this.#chunks.set(from, chunk);
    if (this.#chunks.size > this.capacity) this.#chunks.delete(this.#chunks.keys().next().value!);
    try {
      const data = await chunk.data;
      chunk.end = from + data.byteLength;
      // Consumers can transfer the result to a worker, detaching its buffer.
      return data.slice(start - from, end - from);
    } catch (error) {
      if (this.#chunks.get(from) === chunk) this.#chunks.delete(from);
      throw error;
    }
  }
}

export interface ClosableFile extends File {
  open(): Promise<this>;
  close(): Promise<void>;
  discardTemporaryCopy?(): Promise<void>;
}

/** Read a whole file and release the native handle or the copy it may hold (#9135, #9889). */
export async function readAndClose(file: File): Promise<ArrayBuffer> {
  try {
    return await file.arrayBuffer();
  } finally {
    await releasePickedFile(file);
  }
}

/** Close a picked file, and discard the temporary copy it may have been read from. */
export async function releasePickedFile(file: File): Promise<void> {
  const picked = file as Partial<ClosableFile>;
  try {
    await picked.close?.();
    await picked.discardTemporaryCopy?.();
  } catch (error) {
    console.warn('Failed to release the picked file:', error);
  }
}

export class NativeFile extends File implements ClosableFile {
  #fp: string;
  #name: string;
  #baseDir: BaseDirectory | null;
  #lastModified: number = 0;
  #size: number = -1;
  #type: string = '';

  static MAX_CACHE_CHUNK_SIZE = 1024 * 1024;
  static MAX_CACHE_ITEMS_SIZE = 50;
  #cache = new RangeCache(NativeFile.MAX_CACHE_ITEMS_SIZE, (from, to) => this.#readRange(from, to));

  constructor(fp: string, name?: string, baseDir: BaseDirectory | null = null, type = '') {
    super([], name || fp, { type });
    this.#fp = fp;
    this.#baseDir = baseDir;
    this.#name = name || fp;
  }

  async open() {
    const handle = await open(this.#fp, this.#baseDir ? { baseDir: this.#baseDir } : undefined);
    try {
      const stats = await handle.stat();
      this.#size = stats.size;
      this.#lastModified = stats.mtime ? stats.mtime.getTime() : Date.now();
    } catch (error) {
      await handle.close().catch(console.warn);
      throw error;
    }
    // Slices and streams open their own handles. This one only reads metadata.
    await handle.close();
    return this;
  }

  async close() {
    this.#cache.clear();
  }

  override get name() {
    return this.#name;
  }

  override get type() {
    return this.#type;
  }

  override get size() {
    return this.#size;
  }

  override get lastModified() {
    return this.#lastModified;
  }

  getNativeLocation(): { path: string; baseDir: BaseDirectory | null } {
    return { path: this.#fp, baseDir: this.#baseDir };
  }

  // exclusive reading of the end: [start, end)
  async readData(start: number, end: number): Promise<ArrayBuffer> {
    start = Math.max(0, start);
    end = Math.max(start, Math.min(this.size, end));
    if (end - start > NativeFile.MAX_CACHE_CHUNK_SIZE) return this.#readRange(start, end);
    return this.#cache.read(
      start,
      end,
      Math.min(this.size, start + NativeFile.MAX_CACHE_CHUNK_SIZE),
    );
  }

  async #readRange(start: number, end: number) {
    const handle = await open(this.#fp, this.#baseDir ? { baseDir: this.#baseDir } : undefined);
    try {
      await handle.seek(start, SeekMode.Start);
      const data = new Uint8Array(end - start);
      let offset = 0;
      while (offset < data.length) {
        const read = await handle.read(data.subarray(offset));
        if (!read) throw new Error('Unexpected end of file');
        offset += read;
      }
      return data.buffer;
    } finally {
      await handle.close();
    }
  }

  override slice(start = 0, end = this.size, contentType = this.type): Blob {
    // console.log(`Slicing: ${start}-${end}, size: ${end - start}`);
    const dataPromise = this.readData(start, end);
    return new DeferredBlob(dataPromise, contentType);
  }

  override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    const CHUNK_SIZE = 1024 * 1024;
    let offset = 0;
    let opening: Promise<FileHandle> | undefined;

    const close = async () => {
      const pending = opening;
      opening = undefined;
      if (pending) {
        const handle = await pending;
        await handle.close();
      }
    };

    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: async (controller) => {
        if (offset >= this.size) {
          await close();
          controller.close();
          return;
        }

        opening ??= open(this.#fp, this.#baseDir ? { baseDir: this.#baseDir } : undefined);
        const handle = await opening;
        if (!opening) return; // Cancelled while opening.
        const buffer = new Uint8Array(Math.min(CHUNK_SIZE, this.size - offset));
        let bytesRead;
        try {
          bytesRead = await handle.read(buffer);
        } catch (error) {
          await close().catch(console.warn);
          throw error;
        }
        if (!opening) return;
        if (!bytesRead) {
          await close();
          controller.close();
          return;
        }
        controller.enqueue(buffer.subarray(0, bytesRead));
        offset += bytesRead;
      },
      cancel: close,
    });
  }

  override async text() {
    const blob = this.slice(0, this.size);
    return blob.text();
  }

  override async arrayBuffer() {
    const blob = this.slice(0, this.size);
    return blob.arrayBuffer();
  }
}

const MAX_RANGE_LEN = 1024 * 1000;

export class RemoteFile extends File implements ClosableFile {
  url: string;
  #fetch: typeof fetch;
  #name: string;
  #lastModified: number;
  #size: number = -1;
  #type: string = '';
  // When true, byte ranges are carried in the URL query (?start=&end=) instead
  // of a `Range` header — see fromNativePath().
  #queryRange = false;

  static MAX_CACHE_CHUNK_SIZE = 1024 * 128;
  static MAX_CACHE_ITEMS_SIZE: number = 128;
  static RANGE_SCHEME_ORIGIN = 'http://rangefile.localhost';
  // Bounded concurrency for multi-chunk fetchRange() reads (see fetchRange).
  static MAX_PARALLEL_RANGE_FETCHES = 4;

  #cache = new RangeCache(RemoteFile.MAX_CACHE_ITEMS_SIZE, (from, to) =>
    this.fetchRangePart(from, to - 1),
  );

  constructor(url: string, name?: string, type = '', lastModified = Date.now(), fetcher = fetch) {
    const basename = url.split('/').pop() || 'remote-file';
    super([], name || basename, { type, lastModified });
    this.url = url;
    this.#fetch = fetcher;
    this.#name = name || basename;
    this.#type = type;
    this.#lastModified = lastModified;
  }

  /**
   * Read a local file path through the `rangefile` custom URI scheme, carrying
   * the byte range in the URL query (`?path=&start=&end=`) rather than a
   * `Range` request header.
   *
   * On Android the WebView re-applies a `Range` header's offset to the body
   * returned from an intercepted custom protocol (Chromium 40739128;
   * tauri-apps/tauri#12019, #3725), corrupting any non-zero-start read — so the
   * asset protocol can't back `RemoteFile` there. A query-carried range has no
   * `Range` header, so the WebView delivers the 200 body verbatim while the
   * bytes still stream through the network stack (not the slow Tauri IPC
   * bridge). The Rust handler is scope-gated by `asset_protocol_scope`.
   */
  static fromNativePath(absolutePath: string, name?: string): RemoteFile {
    const url = `${RemoteFile.RANGE_SCHEME_ORIGIN}/?path=${encodeURIComponent(absolutePath)}`;
    const file = new RemoteFile(url, name);
    file.#queryRange = true;
    return file;
  }

  /**
   * Invoke the fetcher unbound. `this.#fetch(...)` would run the default
   * `window.fetch` with this File as `this`, which Chromium and WebKit reject
   * with "Illegal invocation" — the web build and the desktop fast path both
   * rely on that default.
   */
  #call(input: string, init?: RequestInit): Promise<Response> {
    const fetcher = this.#fetch;
    return fetcher(input, init);
  }

  override get name() {
    return this.#name;
  }

  override get type() {
    return this.#type;
  }

  override get size() {
    return this.#size;
  }

  override get lastModified() {
    return this.#lastModified;
  }

  async _open_with_head() {
    const response = await this.#call(this.url, { method: 'HEAD' });
    if (!response.ok) {
      throw new Error(`Failed to fetch file size: ${response.status}`);
    }
    this.#size = Number(response.headers.get('content-length'));
    this.#type = response.headers.get('content-type') || '';
    return this;
  }

  async _open_with_range() {
    const response = await this.#call(this.url, { headers: { Range: `bytes=${0}-${1023}` } });
    if (!response.ok) {
      throw new Error(`Failed to fetch file size: ${response.status}`);
    }
    this.#size = Number(response.headers.get('content-range')?.split('/')[1]);
    this.#type = response.headers.get('content-type') || '';
    await response.body?.cancel();
    return this;
  }

  async _open_with_query() {
    // No `Range` header — the rangefile handler returns the file size in
    // `X-Total-Size` and the requested bytes as a plain 200 body.
    const response = await this.#call(`${this.url}&start=0&end=0`);
    if (!response.ok) {
      throw new Error(`Failed to fetch file size: ${response.status}`);
    }
    this.#size = Number(response.headers.get('x-total-size'));
    this.#type = response.headers.get('content-type') || '';
    // Unread, it keeps a file descriptor of the web view open until it is collected.
    await response.body?.cancel();
    return this;
  }

  async open() {
    if (this.#queryRange) {
      return this._open_with_query();
    }
    // FIXME: currently HEAD request in asset protocol is not supported on Android
    if (getOSPlatform() === 'android') {
      return this._open_with_range();
    } else {
      return this._open_with_head();
    }
  }

  async close(): Promise<void> {
    this.#cache.clear();
  }

  async fetchRangePart(start: number, end: number) {
    start = Math.max(0, start);
    end = Math.min(this.size - 1, end);
    // console.log(`Fetching range: ${start}-${end}, size: ${end - start + 1}`);
    const response = this.#queryRange
      ? await this.#call(`${this.url}&start=${start}&end=${end}`)
      : await this.#call(this.url, { headers: { Range: `bytes=${start}-${end}` } });
    if (!response.ok) {
      throw new Error(`Failed to fetch range: ${response.status}`);
    }
    return response.arrayBuffer();
  }

  // inclusive reading of the end: [start, end]
  async fetchRange(start: number, end: number): Promise<ArrayBuffer> {
    const rangeSize = end - start + 1;

    if (rangeSize > MAX_RANGE_LEN) {
      // The chunks are independent range requests; issue them with bounded
      // concurrency instead of one-by-one. On Android every chunk is a
      // scheme round trip through the WebView network stack, so a multi-MB
      // read (e.g. a large EPUB's central directory) used to serialize N
      // fetches behind each other. Each result is written into its
      // preallocated slot so chunk order is preserved.
      const starts: number[] = [];
      for (let currentStart = start; currentStart <= end; currentStart += MAX_RANGE_LEN) {
        starts.push(currentStart);
      }
      const buffers: ArrayBuffer[] = new Array(starts.length);
      let next = 0;
      await Promise.all(
        Array.from(
          { length: Math.min(RemoteFile.MAX_PARALLEL_RANGE_FETCHES, starts.length) },
          async () => {
            while (next < starts.length) {
              const index = next++;
              const currentStart = starts[index]!;
              const currentEnd = Math.min(currentStart + MAX_RANGE_LEN - 1, end);
              buffers[index] = await this.fetchRangePart(currentStart, currentEnd);
            }
          },
        ),
      );
      const totalSize = buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
      const combinedBuffer = new Uint8Array(totalSize);
      let offset = 0;
      for (const buffer of buffers) {
        combinedBuffer.set(new Uint8Array(buffer), offset);
        offset += buffer.byteLength;
      }
      return combinedBuffer.buffer;
    }
    if (rangeSize > RemoteFile.MAX_CACHE_CHUNK_SIZE) return this.fetchRangePart(start, end);

    // Convert the inclusive request to a half open range before sharing the read.
    // Read ahead by the full size: zip.js asks for 64 KiB at a time, and a block
    // that ends 1 KiB short of its second chunk is read twice.
    const readAheadEnd = start + RemoteFile.MAX_CACHE_CHUNK_SIZE;
    return this.#cache.read(start, end + 1, Math.min(this.size, readAheadEnd));
  }

  override slice(start = 0, end = this.size, contentType = this.type): Blob {
    // console.log(`Slicing: ${start}-${end}, size: ${end - start}`);
    const dataPromise = this.fetchRange(start, end - 1);

    return new DeferredBlob(dataPromise, contentType);
  }

  override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    let offset = 0;

    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: async (controller) => {
        if (offset >= this.size) {
          controller.close();
          return;
        }

        // Reuse a cached small file, then resume at the first unread byte without read-ahead.
        const end = Math.min(offset + MAX_RANGE_LEN, this.size) - 1;
        const buffer =
          offset === 0 ? await this.fetchRange(0, end) : await this.fetchRangePart(offset, end);
        if (!buffer.byteLength) throw new Error('Unexpected end of file');
        // A server can ignore Range and send the whole book on the first request.
        const wholeBook = offset === 0 && buffer.byteLength === this.size;
        if (!wholeBook && buffer.byteLength > end - offset + 1) {
          throw new Error('Range response too long');
        }
        controller.enqueue(new Uint8Array(buffer));
        offset += buffer.byteLength;
      },
    });
  }

  override async text() {
    const blob = this.slice(0, this.size);
    return blob.text();
  }

  override async arrayBuffer() {
    const blob = this.slice(0, this.size);
    return blob.arrayBuffer();
  }
}
