import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

const osMock = vi.hoisted(() => ({ type: 'android' }));
const fsWriteFileMock = vi.fn();
const fsCopyFileMock = vi.fn();
const fsRenameMock = vi.fn();
const fsRemoveMock = vi.fn();
const copyURIToPathMock = vi.fn();

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => osMock.type }));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn().mockResolvedValue(true),
  mkdir: vi.fn().mockResolvedValue(undefined),
  open: vi.fn().mockRejectedValue(new Error('streamed the pick')),
  copyFile: (...args: unknown[]) => fsCopyFileMock(...args),
  rename: (...args: unknown[]) => fsRenameMock(...args),
  remove: (...args: unknown[]) => fsRemoveMock(...args),
  writeFile: (...args: unknown[]) => fsWriteFileMock(...args),
  BaseDirectory: { AppData: 14, AppCache: 16, Temp: 12 },
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock('@tauri-apps/api/path', () => ({
  join: (...parts: string[]) => Promise.resolve(parts.join('/')),
  basename: (p: string) => Promise.resolve(p.split('/').pop() ?? p),
  appDataDir: () => Promise.resolve('/data/user/0/com.bilingify.readest'),
  appConfigDir: () => Promise.resolve('/tmp/app-config'),
  appCacheDir: () => Promise.resolve('/data/user/0/com.bilingify.readest/cache'),
  appLogDir: () => Promise.resolve('/tmp/app-log'),
  tempDir: () => Promise.resolve('/tmp'),
}));

vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/bridge')>()),
  copyURIToPath: (...args: unknown[]) => copyURIToPathMock(...args),
}));

const BOOK = 'Readest/Books/hash/book.epub';
const MB = 1024 * 1024;

/** Stands in for PageFileWriter.kt: appends each message to the cache file it names. */
class FakeFileWriter extends EventTarget {
  files = new Map<string, Buffer>();
  error = '';

  postMessage(message: ArrayBuffer) {
    const id = Buffer.from(message.slice(0, 36)).toString('latin1');
    const held = this.files.get(`${id}.part`) ?? Buffer.alloc(0);
    if (!this.error) {
      this.files.set(`${id}.part`, Buffer.concat([held, Buffer.from(message.slice(36))]));
    }
    queueMicrotask(() =>
      this.dispatchEvent(new MessageEvent('message', { data: `${id}${this.error}` })),
    );
  }
}

const loadFileSystem = async (os: string, writer?: FakeFileWriter) => {
  osMock.type = os;
  vi.stubGlobal('readestFileWriter', writer);
  vi.resetModules();
  const { nativeFileSystem } = await import('@/services/nativeAppService');
  const { NativeFile } = await import('@/utils/file');
  return { fs: nativeFileSystem, NativeFile };
};

// The first test to load the native app service takes 3 s for it.
describe('writing bytes from the page on Android', { timeout: 30000 }, () => {
  let writer: FakeFileWriter;
  let stored: Map<string, Buffer>;

  beforeEach(() => {
    vi.clearAllMocks();
    writer = new FakeFileWriter();
    stored = new Map([[BOOK, Buffer.from('an older file')]]);
    copyURIToPathMock.mockResolvedValue({ success: true });
    fsRemoveMock.mockResolvedValue(undefined);
    fsCopyFileMock.mockImplementation(async (from: string, to: string) => {
      stored.set(to, writer.files.get(from)!);
    });
    fsRenameMock.mockImplementation(async (from: string, to: string) => {
      stored.set(to, writer.files.get(from)!);
      writer.files.delete(from);
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  // The fs plugin's bytes cross Android's IPC as a JSON list of numbers, ~1 MB/s.
  test('sends a buffer over the binary channel, then moves it into place', async () => {
    const { fs } = await loadFileSystem('android', writer);
    const bytes = Uint8Array.from({ length: 9 * MB + 5 }, (_, i) => (i * 31) % 256);

    await fs.writeFile('hash/book.epub', 'Books', bytes.buffer);

    // Counted, so that a failure doesn't print 9 MB.
    expect(fsWriteFileMock.mock.calls.length).toBe(0);
    expect(stored.get(BOOK)!.equals(Buffer.from(bytes))).toBe(true);
    expect(fsRenameMock).toHaveBeenCalledWith(expect.stringMatching(/^[\w-]{36}\.part$/), BOOK, {
      oldPathBaseDir: 16,
      newPathBaseDir: 14,
    });
  });

  test('sends a file the page built the same way', async () => {
    const { fs } = await loadFileSystem('android', writer);
    const pieces = [new Uint8Array([0, 255, 10]), new Uint8Array([13, 128])];
    const file = new File(pieces, 'book.epub');
    // jsdom's File has no stream().
    file.stream = () =>
      new ReadableStream({
        start(controller) {
          for (const piece of pieces) controller.enqueue(piece);
          controller.close();
        },
      });

    await fs.writeFile('hash/book.epub', 'Books', file);

    expect(fsWriteFileMock).not.toHaveBeenCalled();
    expect([...stored.get(BOOK)!]).toEqual([0, 255, 10, 13, 128]);
  });

  test('leaves an empty file for an empty buffer', async () => {
    const { fs } = await loadFileSystem('android', writer);

    await fs.writeFile('hash/book.epub', 'Books', new ArrayBuffer(0));

    expect(stored.get(BOOK)).toHaveLength(0);
  });

  test('copies into a folder a rename cannot reach, such as shared storage', async () => {
    const { fs } = await loadFileSystem('android', writer);
    fsRenameMock.mockRejectedValue(new Error('Cross-device link (os error 18)'));

    await fs.writeFile('hash/book.epub', 'Books', new Uint8Array([1, 2, 3]).buffer);

    expect([...stored.get(BOOK)!]).toEqual([1, 2, 3]);
    expect(fsRemoveMock).toHaveBeenCalledWith(expect.stringMatching(/\.part$/), { baseDir: 16 });
  });

  test('reports a failed write and keeps the older file', async () => {
    const { fs } = await loadFileSystem('android', writer);
    writer.error = 'write failed: ENOSPC (No space left on device)';

    await expect(
      fs.writeFile('hash/book.epub', 'Books', new Uint8Array([1]).buffer),
    ).rejects.toThrow('No space left on device');

    expect(stored.get(BOOK)!.toString()).toBe('an older file');
    expect(fsRemoveMock).toHaveBeenCalled();
  });

  test('keeps the fs plugin where the channel is missing', async () => {
    const { fs } = await loadFileSystem('android');

    await fs.writeFile('hash/book.epub', 'Books', new ArrayBuffer(3));

    expect(fsWriteFileMock).toHaveBeenCalledTimes(1);
  });

  // Rust holds each byte of the JSON list in about 24, so a whole CJK font ran a
  // 1 GB device out of memory (#9565).
  test('sends a large buffer in pieces where the channel is missing', async () => {
    const { fs } = await loadFileSystem('android');
    const bytes = Uint8Array.from({ length: 2 * MB + 5 }, (_, i) => (i * 31) % 256);

    await fs.writeFile('hash/book.epub', 'Books', bytes.buffer);

    const pieces = fsWriteFileMock.mock.calls.map(([path, piece, options]) => ({
      path,
      piece,
      options,
    }));
    expect(pieces.map(({ piece }) => piece.length)).toEqual([MB, MB, 5]);
    expect(pieces.map(({ options }) => !!options.append)).toEqual([false, true, true]);
    expect(pieces.every(({ path, options }) => path === BOOK && options.baseDir === 14)).toBe(true);
    expect(Buffer.concat(pieces.map(({ piece }) => piece)).equals(Buffer.from(bytes))).toBe(true);
  });

  test('sends a large buffer whole on other platforms', async () => {
    const { fs } = await loadFileSystem('macos');

    await fs.writeFile('hash/book.epub', 'Books', new ArrayBuffer(2 * MB + 5));

    expect(fsWriteFileMock.mock.calls.map(([, piece]) => piece.length)).toEqual([2 * MB + 5]);
  });

  // Streaming reads the same URI, so it only made a full disk take longer to report.
  test('reports why a native copy of a pick failed instead of streaming it', async () => {
    const { fs, NativeFile } = await loadFileSystem('android', writer);
    copyURIToPathMock.mockResolvedValue({ success: false, error: 'No space left on device' });
    const pick = new NativeFile('content://com.android.externalstorage.documents/document/1');

    await expect(fs.writeFile('hash/book.epub', 'Books', pick)).rejects.toThrow(
      'No space left on device',
    );
  });
});
