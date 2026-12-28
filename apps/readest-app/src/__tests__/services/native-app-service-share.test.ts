// @vitest-environment happy-dom
import { describe, test, expect, vi, beforeEach } from 'vitest';
import type { ClosableFile } from '@/utils/file';

const osTypeMock = vi.fn().mockReturnValue('macos');
const writeTextFileMock = vi.fn().mockResolvedValue(undefined);
const writeFileMock = vi.fn().mockResolvedValue(undefined);
const mkdirMock = vi.fn().mockResolvedValue(undefined);
const openDialogMock = vi.fn().mockResolvedValue(null);
const saveDialogMock = vi.fn().mockResolvedValue('/tmp/exported.md');
const shareFileMock = vi.fn().mockResolvedValue(undefined);
const copyURIToPathMock = vi.fn().mockResolvedValue({ success: true });
const removeMock = vi.fn().mockResolvedValue(undefined);
const copyFileMock = vi.fn().mockResolvedValue(undefined);
const invokeMock = vi.fn().mockResolvedValue(undefined);
const basenameMock = vi.fn((p: string) => Promise.resolve(p.split('/').pop() ?? p));

vi.mock('@tauri-apps/plugin-os', () => ({
  type: () => osTypeMock(),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn().mockResolvedValue(false),
  mkdir: (...args: unknown[]) => mkdirMock(...args),
  readTextFile: vi.fn().mockResolvedValue(''),
  readFile: vi.fn().mockResolvedValue(new Uint8Array()),
  writeTextFile: (...args: unknown[]) => writeTextFileMock(...args),
  writeFile: (...args: unknown[]) => writeFileMock(...args),
  readDir: vi.fn().mockResolvedValue([]),
  remove: (...args: unknown[]) => removeMock(...args),
  copyFile: (...args: unknown[]) => copyFileMock(...args),
  stat: vi.fn().mockResolvedValue({ size: 0 }),
  BaseDirectory: { AppCache: 16, Temp: 12 },
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...args: unknown[]) => openDialogMock(...args),
  save: (...args: unknown[]) => saveDialogMock(...args),
  ask: vi.fn().mockResolvedValue(true),
}));

vi.mock('@tauri-apps/api/path', () => ({
  join: (...parts: string[]) => Promise.resolve(parts.join('/')),
  basename: (p: string) => basenameMock(p),
  appDataDir: () => Promise.resolve('/tmp/app-data'),
  appConfigDir: () => Promise.resolve('/tmp/app-config'),
  appCacheDir: () => Promise.resolve('/tmp/app-cache'),
  appLogDir: () => Promise.resolve('/tmp/app-log'),
  tempDir: () => Promise.resolve('/tmp'),
}));

vi.mock('@choochmeque/tauri-plugin-sharekit-api', () => ({
  shareFile: (...args: unknown[]) => shareFileMock(...args),
}));

vi.mock('@/utils/bridge', () => ({
  copyURIToPath: (...args: unknown[]) => copyURIToPathMock(...args),
  getStorefrontRegionCode: vi.fn().mockResolvedValue({ regionCode: null }),
  hasAmbientLightSensor: vi.fn().mockResolvedValue({ available: false }),
}));

vi.mock('@/utils/file', () => ({
  NativeFile: class {
    constructor(
      public path: string,
      public name: string,
    ) {}

    async open() {
      return this;
    }
  },
  RemoteFile: class {
    constructor(
      public url: string,
      public name: string,
    ) {}

    async open() {
      return this;
    }
  },
}));

vi.mock('@/utils/files', () => ({
  copyFiles: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/settingsService', () => ({
  getDefaultViewSettings: vi.fn().mockReturnValue({}),
  loadSettings: vi.fn().mockResolvedValue({ migrationVersion: 99999999 }),
  saveSettings: vi.fn().mockResolvedValue(undefined),
}));

// The first import loads the whole module graph, which can take longer than a
// test may (#9877).
await import('@/services/nativeAppService');

async function loadServiceWithOS(os: 'macos' | 'windows' | 'linux' | 'ios' | 'android') {
  osTypeMock.mockReturnValue(os);
  vi.resetModules();
  const mod = await import('@/services/nativeAppService');
  return new mod.NativeAppService();
}

describe('NativeAppService.saveFile share gating', () => {
  beforeEach(() => {
    writeTextFileMock.mockClear();
    writeFileMock.mockClear();
    mkdirMock.mockClear();
    saveDialogMock.mockClear();
    shareFileMock.mockClear();
    copyURIToPathMock.mockClear();
    removeMock.mockClear();
  });

  test('writes a large shared file in pieces on Android (#9565)', async () => {
    const service = await loadServiceWithOS('android');

    await service.saveFile('card.png', new ArrayBuffer(1024 * 1024 + 3), { share: true });

    expect(writeFileMock.mock.calls.map(([, piece]) => piece.length)).toEqual([1024 * 1024, 3]);
    expect(shareFileMock).toHaveBeenCalledTimes(1);
  });

  // The image menu always shares `image.<ext>`, and closes before the file is written.
  test('does not mix the pieces of two shares of the same name', async () => {
    const service = await loadServiceWithOS('android');
    const share = (fill: number) =>
      service.saveFile('image.png', new Uint8Array(1024 * 1024 + 3).fill(fill).buffer, {
        share: true,
      });

    await Promise.all([share(1), share(2)]);

    expect(writeFileMock.mock.calls.map(([, piece]) => piece[0])).toEqual([1, 1, 2, 2]);
  });

  test.each([
    'content://com.android.externalstorage.documents/document/primary%3Aopaque-id',
    'content://com.android.providers.downloads.documents/document/7421',
  ])('resolves the provider display name with basename for %s', async (uri) => {
    const service = await loadServiceWithOS('android');
    basenameMock.mockResolvedValueOnce('Original Manual.pdf');

    const file = await service.openFile(uri, 'None');

    expect(basenameMock).toHaveBeenCalledWith(uri);
    expect(file.name).toBe('Original Manual.pdf');
  });

  test.each([
    ['A%23B.epub', 'A#B.epub'],
    ['100%25.epub', '100%.epub'],
    ['Report%2520Final.epub', 'Report%20Final.epub'],
    ['A%3FB.epub', 'A?B.epub'],
    ['%E4%B8%89%E4%BD%93%20book.epub', '三体 book.epub'],
  ])('decodes an iOS import basename exactly once: %s', async (encodedName, expected) => {
    const service = await loadServiceWithOS('ios');
    const uri = `file:///private/var/Inbox/${encodedName}`;
    const file = await service.openFile(uri, 'None');
    expect(file.name).toBe(expected);
    const request = copyURIToPathMock.mock.calls[0]![0] as { uri: string; dst: string };
    expect(request.uri).toBe(uri);
    expect(request.dst.split('/').pop()).toMatch(/^[0-9a-f-]{36}\.epub$/);
  });

  test.each([
    ['100%25.epub', '100%.epub'],
    ['Report%2520Final.epub', 'Report%20Final.epub'],
  ])('keeps the iOS picker URI encoded until the native copy: %s', async (encodedName, expected) => {
    const service = await loadServiceWithOS('ios');
    const uri = `file:///private/var/Inbox/${encodedName}`;
    openDialogMock.mockResolvedValueOnce([uri]);

    const [selected] = await service.selectFiles('Select Books', ['epub']);
    const file = await service.openFile(selected!, 'None');

    // The pick is handed on as its staged copy (#6297), named as encoded.
    expect(selected!.endsWith(`/${encodedName}`)).toBe(true);
    expect(copyURIToPathMock).toHaveBeenCalledWith(expect.objectContaining({ uri: selected }));
    expect(file.name).toBe(expected);
  });

  test.each([
    ['https://example.com/manual.pdf#zoom=1.25', undefined, 'manual.pdf'],
    ['https://example.com/C%2B%2B.pdf?type=application/pdf', undefined, 'C++.pdf'],
    ['https://example.com/one%5Cpart.pdf', undefined, 'one\\part.pdf'],
    ['https://example.com/manual%FF.pdf', undefined, 'manual%FF.pdf'],
    ['https://example.com/manual.pdf#page=2', 'Original%20Name.pdf', 'Original%20Name.pdf'],
  ])('resolves native URL fallback names for %s with override %s', async (url, name, expected) => {
    const service = await loadServiceWithOS('android');

    const file = await service['fs'].openFile(url, 'None', name);

    expect(file.name).toBe(expected);
  });

  test.each([
    ['linux', '/books/first\\chapter.pdf', undefined, 'first\\chapter.pdf'],
    ['linux', '/books/manual?rev1.pdf', undefined, 'manual?rev1.pdf'],
    ['linux', '/books/Report%20Final.pdf', undefined, 'Report%20Final.pdf'],
    ['windows', 'C:\\books\\Device_Manual.pdf', undefined, 'Device_Manual.pdf'],
    ['windows', 'chapters\\manual.pdf', undefined, 'manual.pdf'],
    ['windows', '\\chapters\\manual.pdf', undefined, 'manual.pdf'],
    ['linux', 'chapters\\manual.pdf', undefined, 'chapters\\manual.pdf'],
    ['windows', '\\\\server\\books\\Device_Manual.pdf', undefined, 'Device_Manual.pdf'],
    ['macos', '/books/book.pdf', 'Original%20Name.pdf', 'Original%20Name.pdf'],
  ] as const)('resolves local %s names for %s', async (os, path, name, expected) => {
    const service = await loadServiceWithOS(os);
    const file = await service['fs'].openFile(path, 'None', name);
    expect(file.name).toBe(expected);
  });

  test('uses a unique cache path for same-named content-provider files', async () => {
    const service = await loadServiceWithOS('android');

    await Promise.all([
      service.openFile('content://com.example.documents/first/book.pdf', 'None'),
      service.openFile('content://com.example.documents/second/book.pdf', 'None'),
    ]);

    const destinations = copyURIToPathMock.mock.calls.map(
      ([request]) => (request as { dst: string }).dst,
    );
    expect(destinations).toHaveLength(2);
    expect(new Set(destinations).size).toBe(2);
    expect(destinations.every((destination) => destination.endsWith('.pdf'))).toBe(true);
  });

  // #8349: an Anna's Archive name fits the 255-byte limit alone, but not with
  // the copy's 37-byte UUID prefix, so the copy failed with ENAMETOOLONG.
  test('names the cache copy within the 255-byte filename limit', async () => {
    const service = await loadServiceWithOS('android');
    const name =
      'Colloquial Cantonese_ The Complete Course for Beginners -- Dana Scott Bourgerie; ' +
      'Keith S_ T_ Tong; Gregory James -- Colloquial Series, 2, 2016 -- Routledge -- ' +
      '9781138958227 -- d5547bd7e83b86029d2b2b4595851333 -- Anna’s Archive.pdf';
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    expect(bytes(name)).toBeGreaterThan(255 - 37);
    basenameMock.mockResolvedValueOnce(name);

    const file = await service.openFile(
      'content://com.android.providers.media.documents/document/document%3A41',
      'None',
    );

    const { dst } = copyURIToPathMock.mock.calls[0]![0] as { dst: string };
    const copyName = dst.split('/').pop()!;
    expect(bytes(copyName)).toBeLessThanOrEqual(255);
    // Audiobook previews play the copy and take its MIME type from the extension.
    expect(copyName.endsWith('.pdf')).toBe(true);
    expect(file.name).toBe(name);
  });

  test('opens an Android provider file whose display name holds a bare %', async () => {
    const service = await loadServiceWithOS('android');
    basenameMock.mockResolvedValueOnce('100% Cantonese drills.pdf');

    const file = await service.openFile(
      'content://com.android.providers.media.documents/document/document%3A40',
      'None',
    );

    expect(copyURIToPathMock).toHaveBeenCalledTimes(1);
    expect(file.name).toBe('100% Cantonese drills.pdf');
  });

  test('uses native share on macOS when share=true', async () => {
    const service = await loadServiceWithOS('macos');
    await service.saveFile('notes.md', 'hello', { share: true, mimeType: 'text/markdown' });
    expect(shareFileMock).toHaveBeenCalledTimes(1);
    expect(saveDialogMock).not.toHaveBeenCalled();
  });

  // Regression: on Windows the sharekit plugin's share UI blocks the main
  // thread waiting on cancel/complete callbacks that may never fire, freezing
  // the app. See issue #4343. Windows must fall through to the save dialog.
  test('falls through to save dialog on Windows when share=true', async () => {
    const service = await loadServiceWithOS('windows');
    await service.saveFile('notes.md', 'hello', { share: true, mimeType: 'text/markdown' });
    expect(shareFileMock).not.toHaveBeenCalled();
    expect(saveDialogMock).toHaveBeenCalledTimes(1);
  });

  test('falls through to save dialog on Linux when share=true', async () => {
    const service = await loadServiceWithOS('linux');
    await service.saveFile('notes.md', 'hello', { share: true, mimeType: 'text/markdown' });
    expect(shareFileMock).not.toHaveBeenCalled();
    expect(saveDialogMock).toHaveBeenCalledTimes(1);
  });

  // Regression (#4680): Tauri's Temp dir IS the Android cache dir, and the
  // sharekit plugin copies the shared file to `<cacheDir>/<name>` before
  // sharing. Writing the shareable file to the Temp ROOT makes that copy a
  // self-copy whose output stream truncates the source to 0 bytes (the shared
  // image came out 0 KB). The shareable file must live in a Temp SUBDIRECTORY.
  test('writes the shareable file to a Temp subdirectory to avoid self-copy truncation', async () => {
    const service = await loadServiceWithOS('android');
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    await service.saveFile('image.png', bytes, { share: true, mimeType: 'image/png' });

    expect(shareFileMock).toHaveBeenCalledTimes(1);
    const sharedPath = shareFileMock.mock.calls[0]![0] as string;
    // Must NOT be `<tempDir>/image.png` — that collides with the plugin's
    // `File(cacheDir, "image.png")` destination and truncates to 0 bytes.
    expect(sharedPath).not.toBe('/tmp/image.png');
    expect(sharedPath).toContain('/shared/');
    expect(writeFileMock.mock.calls[0]![0]).toBe('shared/image.png');
    // The subdirectory is created before writing.
    expect(mkdirMock).toHaveBeenCalled();
  });

  // Regression (#6713): Android 10 resolves Tauri's Temp dir to the
  // unwritable /data/local/tmp, so Temp files must live in the app cache.
  test('stages Temp files in the app cache on Android', async () => {
    const service = await loadServiceWithOS('android');
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    await service.saveFile('image.png', bytes, { share: true, mimeType: 'image/png' });

    expect(writeFileMock).toHaveBeenCalledWith('shared/image.png', expect.any(Uint8Array), {
      baseDir: 16, // AppCache
    });
    expect(shareFileMock.mock.calls[0]![0]).toBe('/tmp/app-cache/shared/image.png');
  });

  test('keeps Temp files in the temp dir on iOS', async () => {
    const service = await loadServiceWithOS('ios');
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    await service.saveFile('image.png', bytes, { share: true, mimeType: 'image/png' });

    expect(shareFileMock.mock.calls[0]![0]).toBe('file:///tmp/shared/image.png');
  });

  // Regression (#6719): the iOS plugin parses the path with `URL(string:)`,
  // which on iOS 16 returns nil for a space or non-ASCII character, so the
  // share sheet never opened. It gets a percent-encoded file URL instead.
  test('hands iOS a percent-encoded file URL', async () => {
    const service = await loadServiceWithOS('ios');
    await service.saveFile('三体 (1).md', 'notes', { share: true, mimeType: 'text/markdown' });

    expect(shareFileMock.mock.calls[0]![0]).toBe('file:///tmp/shared/%E4%B8%89%E4%BD%93%20(1).md');
  });

  // An iOS "Open with" book keeps its decoded `file://` URI as its file path.
  test('does not re-wrap a file URI on iOS', async () => {
    const service = await loadServiceWithOS('ios');
    await service.saveFile('My Book.epub', null, {
      share: true,
      filePath: 'file:///private/var/Inbox/My Book.epub',
    });

    expect(shareFileMock.mock.calls[0]![0]).toBe('file:///private/var/Inbox/My%20Book.epub');
    expect(removeMock).toHaveBeenCalledWith('/tmp/My Book.epub');
  });

  // The iOS plugin copies the file to `<tmp>/<name>` and silently keeps an
  // existing copy, so a second export of the same book shared the first one.
  test('clears the plugin copy of a previous share on iOS', async () => {
    const service = await loadServiceWithOS('ios');
    await service.saveFile('notes.md', 'hello', { share: true, mimeType: 'text/markdown' });

    expect(removeMock).toHaveBeenCalledWith('/tmp/notes.md');
    expect(removeMock.mock.invocationCallOrder[0]).toBeLessThan(
      shareFileMock.mock.invocationCallOrder[0]!,
    );
  });

  // The book "Send" flow hands an already-on-disk file straight to the share
  // sheet via `filePath` and passes `null` content so nothing gets re-buffered
  // into memory. The file at `filePath` must be shared verbatim without any
  // write happening first.
  test('shares the file at filePath without buffering when content is null', async () => {
    const service = await loadServiceWithOS('macos');
    await service.saveFile('book.epub', null, {
      share: true,
      mimeType: 'application/epub+zip',
      filePath: '/abs/path/book.epub',
    });
    expect(shareFileMock).toHaveBeenCalledTimes(1);
    expect(shareFileMock).toHaveBeenCalledWith(
      '/abs/path/book.epub',
      expect.objectContaining({ mimeType: 'application/epub+zip' }),
    );
    expect(writeFileMock).not.toHaveBeenCalled();
    expect(writeTextFileMock).not.toHaveBeenCalled();
    expect(saveDialogMock).not.toHaveBeenCalled();
  });
});

// iOS deletes each copy the picker leaves in the app's Inbox about a minute
// after making it, so a long import failed on every book it reached later
// (#6297). The picks are copied into a folder of the app's own first.
describe('NativeAppService.selectFiles on iOS keeps the picks past the Inbox', () => {
  const inbox =
    'file:///private/var/mobile/Containers/Data/Application/ABC/tmp/com.bilingify.readest-Inbox';

  beforeEach(() => {
    copyFileMock.mockReset().mockResolvedValue(undefined);
    removeMock.mockReset().mockResolvedValue(undefined);
  });

  test('copies every pick out of the Inbox and hands on the copies', async () => {
    const service = await loadServiceWithOS('ios');
    const names = [
      ['My%20Book.epub', 'My Book.epub'],
      ['100%25.epub', '100%.epub'],
      ['Report%2520Final.epub', 'Report%20Final.epub'],
      ['%E4%B8%AD%E6%96%87.epub', '中文.epub'],
    ] as const;
    openDialogMock.mockResolvedValueOnce(names.map(([encoded]) => `${inbox}/${encoded}`));

    const selected = await service.selectFiles('Select Books', []);

    expect(selected).toHaveLength(names.length);
    names.forEach(([encoded, name], i) => {
      const call = copyFileMock.mock.calls.find(([src]) => src === `${inbox}/${encoded}`);
      expect(call, `no copy of ${encoded}`).toBeDefined();
      const dst = call![1] as string;
      expect(dst).toMatch(/^\/tmp\/picked-files\/[0-9a-f-]{36}\//);
      expect(dst.split('/').pop()).toBe(name);
      // The native copy decodes the URI once; it must name the copy, and
      // the book keeps its name.
      expect(selected[i]).not.toContain('Inbox');
      expect(decodeURIComponent(selected[i]!.slice('file://'.length))).toBe(dst);
    });
  });

  test('hands on a pick it could not copy as it was', async () => {
    const service = await loadServiceWithOS('ios');
    const uri = `${inbox}/Gone.epub`;
    openDialogMock.mockResolvedValueOnce([uri]);
    copyFileMock.mockRejectedValueOnce(new Error('No such file or directory'));

    expect(await service.selectFiles('Select Books', [])).toEqual([uri]);
  });

  test('clears copies an earlier launch left behind', async () => {
    const service = await loadServiceWithOS('ios');
    await service.init();

    expect(removeMock).toHaveBeenCalledWith(
      'picked-files',
      expect.objectContaining({ recursive: true }),
    );
  });

  test('does not hold up the launch for that cleanup', async () => {
    const service = await loadServiceWithOS('ios');
    removeMock.mockImplementation((path: string) =>
      path === 'picked-files' ? new Promise(() => {}) : Promise.resolve(),
    );

    const launched = service.init().then(() => 'launched');
    const heldUp = new Promise((resolve) => setTimeout(() => resolve('held up'), 1000));
    expect(await Promise.race([launched, heldUp])).toBe('launched');
  });

  test('copies the picks only once that cleanup is done', async () => {
    const service = await loadServiceWithOS('ios');
    let finishCleanup!: () => void;
    removeMock.mockImplementation((path: string) =>
      path === 'picked-files'
        ? new Promise<void>((resolve) => {
            finishCleanup = resolve;
          })
        : Promise.resolve(),
    );
    await service.init();
    openDialogMock.mockResolvedValueOnce([`${inbox}/Book.epub`]);

    const selecting = service.selectFiles('Select Books', []);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(copyFileMock).not.toHaveBeenCalled();

    finishCleanup();
    await selecting;
    expect(copyFileMock).toHaveBeenCalledTimes(1);
  });

  // Callers that ask for the app service while it starts each get an
  // instance of their own, and each runs init.
  test("leaves this launch's picks alone when another instance starts", async () => {
    const first = await loadServiceWithOS('ios');
    const { NativeAppService } = await import('@/services/nativeAppService');
    const second = new NativeAppService();
    await first.init();
    openDialogMock.mockResolvedValueOnce([`${inbox}/Book.epub`]);
    await first.selectFiles('Select Books', []);
    removeMock.mockClear();

    await second.init();

    expect(removeMock).not.toHaveBeenCalledWith('picked-files', expect.anything());
  });
});

// openFile copies a pick it can't read in place into the cache. An import that
// was cut short, and most other uses, left that copy behind (#9889).
describe.each(['android', 'ios'] as const)('copies of picked files on %s', (os) => {
  const leftover = '/tmp/app-cache/0b3e7a52-9c1d-4f6e-8a7b-1c2d3e4f5a6b.zip';
  const others = [
    '/tmp/app-cache/thumbnail.png',
    '/tmp/app-cache/tts-0b3e7a52-9c1d-4f6e-8a7b-1c2d3e4f5a6b.mp3',
    '/tmp/app-cache/0b3e7a52.zip',
    // A large file on its way to where it belongs (writeThroughChannel).
    '/tmp/app-cache/1c4f8b63-0d2e-4a7f-9b8c-2d3e4f5a6b7c.part',
  ];
  const pick = os === 'ios' ? 'file:///private/Book.epub' : 'content://com.example/Book.epub';
  let listCache: () => Promise<{ path: string; size: number }[]>;

  beforeEach(() => {
    copyURIToPathMock.mockClear();
    removeMock.mockReset().mockResolvedValue(undefined);
    listCache = async () => [leftover, ...others].map((path) => ({ path, size: 1 }));
    invokeMock.mockImplementation(async (command: string, args?: { path: string }) =>
      command === 'read_dir' && args?.path === '/tmp/app-cache' ? listCache() : undefined,
    );
    return () => invokeMock.mockReset().mockResolvedValue(undefined);
  });

  const removed = () => removeMock.mock.calls.map(([path]) => path);

  test('are removed at the next launch, and nothing else is', async () => {
    const service = await loadServiceWithOS(os);
    await service.init();

    const fromCache = () => removed().filter((path) => String(path).startsWith('/tmp/app-cache/'));
    await vi.waitFor(() => expect(fromCache()).toEqual([leftover]));
  });

  test('are made only once the old ones are gone', async () => {
    let listed!: (files: { path: string; size: number }[]) => void;
    listCache = () => new Promise((resolve) => (listed = resolve));
    const service = await loadServiceWithOS(os);
    await service.init();

    const opening = service.openFile(pick, 'None');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(copyURIToPathMock).not.toHaveBeenCalled();

    listed([]);
    await opening;
    expect(copyURIToPathMock).toHaveBeenCalledTimes(1);
  });

  test('stay when another instance starts during this launch', async () => {
    const first = await loadServiceWithOS(os);
    const { NativeAppService } = await import('@/services/nativeAppService');
    await first.init();
    await first.openFile(pick, 'None');
    removeMock.mockClear();
    const { dst } = copyURIToPathMock.mock.lastCall![0] as { dst: string };
    listCache = async () => [{ path: dst, size: 1 }];

    await new NativeAppService().init();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(removed()).not.toContain(dst);
  });

  test('can be discarded once they are read', async () => {
    const service = await loadServiceWithOS(os);
    const file = (await service.openFile(pick, 'None')) as ClosableFile;
    await file.discardTemporaryCopy?.();

    const { dst } = copyURIToPathMock.mock.lastCall![0] as { dst: string };
    expect(removed()).toEqual([dst]);
  });
});
