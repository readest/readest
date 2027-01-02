// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AppService } from '@/types/system';

const basenameMock = vi.fn(async (path: string) => path.split('/').pop() || path);

vi.mock('@tauri-apps/api/path', () => ({
  basename: (path: string) => basenameMock(path),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
}));

const envMock: Record<string, string> = {};
const invokeMock = vi.fn(async (cmd: string, args?: { name?: string }) => {
  if (cmd === 'get_environment_variable') return envMock[args?.name ?? ''] ?? '';
  return '';
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: { name?: string }) => invokeMock(cmd, args),
}));

import { FILE_SELECTION_PRESETS, useFileSelector } from '@/hooks/useFileSelector';
import { eventDispatcher } from '@/utils/event';

const _ = (key: string, options: Record<string, string | number> = {}) =>
  Object.entries(options).reduce(
    (text, [name, value]) => text.replace(`{{${name}}}`, `${value}`),
    key,
  );

const makeAppService = (
  platform: 'ios' | 'android' | 'linux',
  picked: string[],
): { appService: AppService; selectFiles: ReturnType<typeof vi.fn> } => {
  const selectFiles = vi.fn(async () => picked);
  const appService = {
    isIOSApp: platform === 'ios',
    isAndroidApp: platform === 'android',
    isLinuxApp: platform === 'linux',
    selectFiles,
  } as unknown as AppService;
  return { appService, selectFiles };
};

beforeEach(() => {
  basenameMock.mockClear();
  invokeMock.mockClear();
  for (const key of Object.keys(envMock)) delete envMock[key];
});

describe('useFileSelector cover selection', () => {
  test('iOS: asks the native picker for the image extensions so the photo picker opens', async () => {
    const { appService, selectFiles } = makeAppService('ios', [
      'file:///private/var/mobile/Containers/Data/Application/ABC/Library/Caches/photo.jpg',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    await select({ type: 'covers', multiple: false });

    // The iOS branch currently passes `[]` (unfiltered), which makes the Tauri
    // dialog plugin fall back to the Files document picker instead of the
    // Photos (PHPicker) UI.
    expect(selectFiles).toHaveBeenCalledWith(expect.any(String), ['png', 'jpg', 'jpeg', 'gif']);
  });

  test('iOS: keeps a picked HEIC photo instead of silently dropping it', async () => {
    const { appService } = makeAppService('ios', [
      'file:///private/var/mobile/Containers/Data/Application/ABC/Library/Caches/IMG_0001.heic',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'covers', multiple: false });

    // A HEIC photo is the iPhone camera default. Dropping it here makes the
    // "Change cover image" button a silent no-op.
    expect(result.files).toHaveLength(1);
  });

  test('Android: leaves the MIME-filtered picker result untouched', async () => {
    const { appService, selectFiles } = makeAppService('android', [
      'content://media/external/images/media/42',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'covers', multiple: false });

    expect(selectFiles).toHaveBeenCalledWith(expect.any(String), ['png', 'jpg', 'jpeg', 'gif']);
    expect(result.files).toHaveLength(1);
  });
});

describe('useFileSelector audiobook selection', () => {
  test('web: advertises M4B explicitly when the browser has no MIME registration for it', () => {
    expect(FILE_SELECTION_PRESETS.audio.accept.split(',')).toContain('.m4b');
  });

  test('Android: uses an unfiltered picker so M4B files are selectable, then filters locally', async () => {
    basenameMock.mockResolvedValueOnce('Novel.m4b');
    const { appService, selectFiles } = makeAppService('android', [
      'content://com.android.providers.downloads/document/42',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'audio', multiple: true });

    expect(selectFiles).toHaveBeenCalledWith(expect.any(String), []);
    expect(result.files).toEqual([expect.objectContaining({ name: 'Novel.m4b' })]);
  });
});

describe('useFileSelector under gamescope (SteamOS Gaming Mode, #3049)', () => {
  test('Linux in a gamescope session: explains that the file dialog cannot appear', async () => {
    envMock['GAMESCOPE_WAYLAND_DISPLAY'] = 'gamescope-0';
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch').mockResolvedValue();
    const { appService } = makeAppService('linux', []);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });

    // The gamescope session runs no XDG portal backend, so the FileChooser
    // dialog never opens and the empty result looks exactly like a user
    // cancel. Without a toast the import button is a silent no-op.
    expect(dispatchSpy).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({
        type: 'info',
        message: expect.stringContaining('Gaming Mode'),
      }),
    );
    expect(result.files).toHaveLength(0);
    dispatchSpy.mockRestore();
  });

  test('Linux on a regular desktop: no toast, dialog result is untouched', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch').mockResolvedValue();
    const { appService } = makeAppService('linux', ['/home/user/books/book.epub']);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });

    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(result.files).toHaveLength(1);
    dispatchSpy.mockRestore();
  });

  test('preserves a literal question mark in a local book filename', async () => {
    const path = '/home/user/books/Who is there?.epub';
    const { appService } = makeAppService('linux', [path]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });
    expect(result.files).toEqual([{ path, name: 'Who is there?.epub' }]);
  });

  test('non-Linux platforms never probe the environment', async () => {
    const { appService } = makeAppService('android', ['content://media/external/file/42']);
    const { selectFiles: select } = useFileSelector(appService, _);

    await select({ type: 'books', multiple: true });

    expect(invokeMock).not.toHaveBeenCalled();
  });
});

// Issue #5959: a re-download saved as "book.epub (1)" was dropped by the
// client-side whitelist that the unfiltered mobile pickers rely on, and the
// caller cannot tell an all-dropped selection from a user cancel — so picking
// the file did nothing at all, with no error.
describe('useFileSelector book selection with a duplicate-download marker', () => {
  test('Android: keeps a book whose duplicate marker landed after the extension', async () => {
    basenameMock.mockResolvedValueOnce('The_Amazing_Traveling.epub (1)');
    const { appService } = makeAppService('android', [
      'content://com.android.providers.downloads/document/42',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });

    expect(result.files).toEqual([
      expect.objectContaining({ name: 'The_Amazing_Traveling.epub (1)' }),
    ]);
  });

  test('iOS: keeps it too', async () => {
    const { appService } = makeAppService('ios', [
      'file:///private/var/mobile/Containers/Data/Application/ABC/Documents/Novel.epub (2)',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });

    expect(result.files).toHaveLength(1);
  });

  // #10219: one picked by hand is an audiobook.
  test('Android: keeps an MP3 and an M4A picked as books', async () => {
    basenameMock.mockResolvedValueOnce('a.mp3').mockResolvedValueOnce('b.m4a');
    const { appService } = makeAppService('android', [
      'content://com.android.providers.downloads/document/8',
      'content://com.android.providers.downloads/document/9',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });

    expect(result.files.map((file) => file.name)).toEqual(['a.mp3', 'b.m4a']);
  });

  test('reports the files it dropped instead of returning an empty selection silently', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch').mockResolvedValue();
    // .doc (legacy binary Word) stays unsupported; .docx converts to EPUB on
    // import and is therefore an accepted book extension now.
    basenameMock.mockResolvedValueOnce('resume.doc');
    const { appService } = makeAppService('android', [
      'content://com.android.providers.downloads/document/7',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });

    expect(result.files).toHaveLength(0);
    expect(result.skipped).toEqual(['resume.doc']);
    // The caller names them once the rest has imported (#6991).
    expect(dispatchSpy).not.toHaveBeenCalled();
    dispatchSpy.mockRestore();
  });

  test('stays quiet when the user simply cancels the picker', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch').mockResolvedValue();
    const { appService } = makeAppService('android', []);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });

    expect(result.files).toHaveLength(0);
    expect(dispatchSpy).not.toHaveBeenCalled();
    dispatchSpy.mockRestore();
  });
});

describe('useFileSelector reports every file it skips', () => {
  test('keeps the supported file and still names the one it dropped', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch').mockResolvedValue();
    basenameMock.mockResolvedValueOnce('novel.epub').mockResolvedValueOnce('resume.doc');
    const { appService } = makeAppService('android', [
      'content://com.android.providers.downloads/document/1',
      'content://com.android.providers.downloads/document/2',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });

    expect(result.files).toEqual([expect.objectContaining({ name: 'novel.epub' })]);
    // Only the rejected file is named, and the caller toasts it after the
    // import, whose own success toast would replace it (#6991).
    expect(result.skipped).toEqual(['resume.doc']);
    expect(dispatchSpy).not.toHaveBeenCalled();
    dispatchSpy.mockRestore();
  });

  test('does not claim a book import failed for a non-book selection', async () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch').mockResolvedValue();
    basenameMock.mockResolvedValueOnce('lecture.pptx');
    const { appService } = makeAppService('android', [
      'content://com.android.providers.downloads/document/9',
    ]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'audio', multiple: true });

    expect(result.files).toHaveLength(0);
    expect(result.skipped).toBeUndefined();
    // The only message we have translated talks about books; an audio pick
    // must not borrow it.
    for (const [, payload] of dispatchSpy.mock.calls) {
      expect((payload as { message?: string }).message ?? '').not.toContain('book');
    }
    dispatchSpy.mockRestore();
  });
});

// The iOS picker URI now stays encoded until the native copy (#7946), and
// `basename` there splits the string without decoding it.
describe('useFileSelector iOS picker names', () => {
  test.each([
    ['My%20Book.epub', 'My Book.epub'],
    ['100%25.epub', '100%.epub'],
    ['Report%2520Final.epub', 'Report%20Final.epub'],
    ['%E4%B8%AD%E6%96%87.epub', '中文.epub'],
  ])('names %s by its decoded filename', async (encodedName, name) => {
    const path = `file:///private/var/mobile/Containers/Data/Application/ABC/tmp/Inbox/${encodedName}`;
    const { appService } = makeAppService('ios', [path]);
    const { selectFiles: select } = useFileSelector(appService, _);

    const result = await select({ type: 'books', multiple: true });
    expect(result.files).toEqual([{ path, name }]);
  });
});
