// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  act,
  render,
  renderHook,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from '@testing-library/react';

/**
 * Synced custom fonts download on demand (issue #6654): a font pulled from
 * the cloud is listed as a cloud-only card until the user taps it.
 */

const { env, selectFiles } = vi.hoisted(() => ({
  env: { appService: {} as Record<string, unknown>, envConfig: {} as Record<string, unknown> },
  selectFiles: vi.fn(),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => env,
}));
vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles }),
}));
vi.mock('@/helpers/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/settings')>()),
  saveViewSettings: vi.fn(),
}));
vi.mock('@/services/sync/replicaBinaryUpload', () => ({
  queueReplicaBinaryUpload: vi.fn(),
  queueReplicaBinaryDownload: vi.fn(async () => 'transfer-1'),
  queueReplicaBinaryDelete: vi.fn(),
}));
vi.mock('@/services/sync/file/runLibrarySync', () => ({
  runFileFontDownload: vi.fn(async () => false),
}));
vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaUpsert: vi.fn(),
  publishReplicaDelete: vi.fn(),
}));

import DialogMenu from '@/components/settings/DialogMenu';
import { useLinkedFonts } from '@/hooks/useCustomFonts';
import CustomFonts from '@/components/settings/CustomFonts';
import { useCustomFontStore } from '@/store/customFontStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferStore } from '@/store/transferStore';
import { saveViewSettings } from '@/helpers/settings';
import { queueReplicaBinaryDownload } from '@/services/sync/replicaBinaryUpload';
import { runFileFontDownload } from '@/services/sync/file/runLibrarySync';
import { eventDispatcher } from '@/utils/event';
import type { CustomFont } from '@/styles/fonts';
import type { SystemSettings } from '@/types/settings';

const cloudFont = (overrides: Partial<CustomFont> = {}): CustomFont => ({
  id: 'inter-regular',
  contentId: 'hash-regular',
  name: 'Inter Regular',
  family: 'Inter',
  bundleDir: 'inter-regular',
  path: 'inter-regular/Inter-Regular.ttf',
  unavailable: true,
  ...overrides,
});

beforeEach(() => {
  useSettingsStore.setState({
    settings: {
      globalViewSettings: { defaultFont: 'Sans-serif', serifFont: '', sansSerifFont: '' },
    } as unknown as SystemSettings,
  });
  useTransferStore.setState({ transfers: {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useCustomFontStore.setState({ linkedFonts: [] });
  vi.clearAllMocks();
  env.appService = {};
  env.envConfig = {};
});

describe('CustomFonts download on demand', () => {
  it('marks a family that is not on this device as downloadable', () => {
    useCustomFontStore.setState({ fonts: [cloudFont()] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    expect(screen.getByRole('img', { name: 'Download from Cloud' })).not.toBeNull();
  });

  it('downloads every missing weight of the tapped family and selects it', async () => {
    const bold = cloudFont({ id: 'inter-bold', contentId: 'hash-bold', name: 'Inter Bold' });
    useCustomFontStore.setState({ fonts: [cloudFont(), bold] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));

    await waitFor(() => expect(saveViewSettings).toHaveBeenCalled());
    expect(vi.mocked(queueReplicaBinaryDownload).mock.calls.map(([, f]) => f.name)).toEqual([
      'Inter Regular',
      'Inter Bold',
    ]);
    expect(saveViewSettings).toHaveBeenCalledWith({}, '', 'sansSerifFont', 'Inter');
  });

  it('shows progress while the family is downloading', () => {
    useCustomFontStore.setState({ fonts: [cloudFont()] });
    useTransferStore.getState().addReplicaTransfer('font', 'hash-regular', 'Inter', 'download');
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    expect(screen.getByRole('status', { name: 'Downloading…' })).not.toBeNull();
    expect(screen.queryByRole('img', { name: 'Download from Cloud' })).toBeNull();
  });

  it('downloads from a file sync backend before Readest Cloud (#7793)', async () => {
    vi.mocked(runFileFontDownload).mockResolvedValueOnce(true);
    useCustomFontStore.setState({ fonts: [cloudFont()] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));

    await waitFor(() => expect(saveViewSettings).toHaveBeenCalled());
    expect(runFileFontDownload).toHaveBeenCalledWith(
      env.envConfig,
      expect.objectContaining({ contentId: 'hash-regular' }),
    );
    expect(queueReplicaBinaryDownload).not.toHaveBeenCalled();
  });

  it('prefers Readest Cloud over a backend with Sync Custom Fonts off (#7965)', async () => {
    useCustomFontStore.setState({ fonts: [cloudFont()] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));

    await waitFor(() => expect(saveViewSettings).toHaveBeenCalled());
    expect(queueReplicaBinaryDownload).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runFileFontDownload).mock.calls.map(([, , off]) => off)).toEqual([undefined]);
  });

  it('fetches a listed font from a backend with Sync Custom Fonts off when nothing else can (#7965)', async () => {
    vi.mocked(runFileFontDownload).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.mocked(queueReplicaBinaryDownload).mockResolvedValueOnce(null);
    useCustomFontStore.setState({ fonts: [cloudFont()] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));

    await waitFor(() => expect(saveViewSettings).toHaveBeenCalled());
    expect(vi.mocked(runFileFontDownload).mock.calls.map(([, , off]) => off)).toEqual([
      undefined,
      true,
    ]);
  });

  it('shows progress while a file sync backend downloads the family', async () => {
    vi.mocked(runFileFontDownload).mockReturnValueOnce(new Promise(() => {}));
    useCustomFontStore.setState({ fonts: [cloudFont()] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));

    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Downloading…' })).not.toBeNull(),
    );
  });

  it('keeps a later pick when an earlier family finishes downloading', async () => {
    let finishDownload: (done: boolean) => void = () => {};
    vi.mocked(runFileFontDownload).mockReturnValueOnce(
      new Promise((resolve) => {
        finishDownload = resolve;
      }),
    );
    const lora = cloudFont({ id: 'lora', contentId: 'hash-lora', name: 'Lora', family: 'Lora' });
    useCustomFontStore.setState({ fonts: [cloudFont(), { ...lora, unavailable: undefined }] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));
    fireEvent.click(screen.getByText('Lora'));
    finishDownload(true);

    await waitFor(() => expect(screen.queryByRole('status', { name: 'Downloading…' })).toBeNull());
    expect(vi.mocked(saveViewSettings).mock.calls.map(([, , , family]) => family)).toEqual([
      'Lora',
    ]);
  });

  it('keeps the spinner while a repeated pick of the family still downloads', async () => {
    let failFirst: (done: boolean) => void = () => {};
    vi.mocked(runFileFontDownload)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          failFirst = resolve;
        }),
      )
      .mockReturnValueOnce(new Promise(() => {}));
    vi.mocked(queueReplicaBinaryDownload).mockResolvedValueOnce(null);
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    useCustomFontStore.setState({ fonts: [cloudFont()] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));
    fireEvent.click(screen.getByText('Inter'));
    failFirst(false);

    await waitFor(() => expect(dispatch).toHaveBeenCalledWith('toast', expect.anything()));
    expect(screen.queryByRole('status', { name: 'Downloading…' })).not.toBeNull();
  });

  // Issue #9441: the user's own copy of a font that is also listed from another
  // device can be a different file, so the listed one stays next to it.
  it('uses a face that is on this device instead of downloading its cloud copy', () => {
    const face = { style: 'normal', weight: 400 };
    const imported = cloudFont({
      ...face,
      id: 'imported',
      contentId: 'hash-imported',
      variable: false,
      unavailable: undefined,
    });
    useCustomFontStore.setState({ fonts: [cloudFont(face), imported] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    expect(screen.queryByRole('img', { name: 'Download from Cloud' })).toBeNull();
    fireEvent.click(screen.getByText('Inter'));
    expect(runFileFontDownload).not.toHaveBeenCalled();
    expect(queueReplicaBinaryDownload).not.toHaveBeenCalled();
    expect(saveViewSettings).toHaveBeenCalledWith({}, '', 'sansSerifFont', 'Inter');
  });

  it('still downloads a missing weight that has the same name as one on this device', async () => {
    // A font with Chinese style names is named by its family alone, so every
    // weight has the same name.
    const face = { name: '思源宋体', family: '思源宋体', style: 'normal' };
    const regular = cloudFont({ ...face, weight: 400, variable: false, unavailable: undefined });
    const bold = cloudFont({ ...face, id: 'bold', contentId: 'hash-bold', weight: 700 });
    useCustomFontStore.setState({ fonts: [regular, bold] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('思源宋体'));

    await waitFor(() => expect(saveViewSettings).toHaveBeenCalled());
    expect(vi.mocked(queueReplicaBinaryDownload).mock.calls.map(([, f]) => f.contentId)).toEqual([
      'hash-bold',
    ]);
  });

  it('downloads the cloud copy when the local file cannot be opened', async () => {
    const broken = cloudFont({
      id: 'imported',
      contentId: 'hash-imported',
      unavailable: undefined,
      error: 'No such file or directory (os error 2)',
    });
    vi.mocked(queueReplicaBinaryDownload).mockResolvedValueOnce(null);
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    useCustomFontStore.setState({ fonts: [cloudFont(), broken] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));

    await waitFor(() => expect(dispatch).toHaveBeenCalledWith('toast', expect.anything()));
    expect(vi.mocked(queueReplicaBinaryDownload).mock.calls.map(([, f]) => f.contentId)).toEqual([
      'hash-regular',
    ]);
    expect(saveViewSettings).not.toHaveBeenCalled();
  });

  it('selects a family that is partly on this device when the rest cannot be downloaded', async () => {
    vi.mocked(queueReplicaBinaryDownload).mockResolvedValueOnce(null);
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const bold = cloudFont({ id: 'inter-bold', contentId: 'hash-bold', name: 'Inter Bold' });
    useCustomFontStore.setState({ fonts: [cloudFont({ unavailable: undefined }), bold] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));

    await waitFor(() => expect(saveViewSettings).toHaveBeenCalled());
    expect(saveViewSettings).toHaveBeenCalledWith({}, '', 'sansSerifFont', 'Inter');
    expect(dispatch).toHaveBeenCalledWith('toast', { type: 'error', message: 'Download failed' });
  });

  it('does not select a family with no face on this device when its download fails', async () => {
    vi.mocked(queueReplicaBinaryDownload).mockResolvedValueOnce(null);
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    useCustomFontStore.setState({ fonts: [cloudFont()] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Inter'));

    await waitFor(() => expect(dispatch).toHaveBeenCalledWith('toast', expect.anything()));
    expect(saveViewSettings).not.toHaveBeenCalled();
  });

  it('does not download a family that is already on this device', () => {
    useCustomFontStore.setState({ fonts: [cloudFont({ unavailable: undefined })] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    expect(screen.queryByRole('img', { name: 'Download from Cloud' })).toBeNull();
    fireEvent.click(screen.getByText('Inter'));
    expect(queueReplicaBinaryDownload).not.toHaveBeenCalled();
    expect(saveViewSettings).toHaveBeenCalledWith({}, '', 'sansSerifFont', 'Inter');
  });
});

describe('CustomFonts import', () => {
  it('restores saved links when an unlink fails and another unlink arrives', async () => {
    const links = ['/fonts/Inter.ttf', '/fonts/Lora.ttf'];
    const pending = Promise.withResolvers<void>();
    const saveSettings = vi.fn(() => pending.promise);
    env.appService = { isDesktopApp: true, saveSettings };
    env.envConfig = { getAppService: async () => env.appService };
    useSettingsStore.getState().settings.linkedFontPaths = links;
    useCustomFontStore.setState({
      fonts: [],
      linkedFonts: links.map((path) => ({ id: path, path, name: path })),
    });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Unlink /fonts/Inter.ttf' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unlink /fonts/Lora.ttf' }));
    pending.reject(new Error('disk full'));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings.linkedFontPaths).toEqual(links),
    );
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });

  it('keeps linked and imported fonts when clearing the links fails', async () => {
    const links = ['/fonts/Inter.woff2'];
    useSettingsStore.getState().settings.linkedFontPaths = links;
    const deleteFont = vi.fn();
    env.appService = {
      deleteFont,
      saveSettings: vi.fn().mockRejectedValue(new Error('disk full')),
    };
    env.envConfig = { getAppService: async () => env.appService };
    const imported = cloudFont();
    useCustomFontStore.setState({ fonts: [imported] });
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    render(<DialogMenu bookKey='' activePanel='Font' onReset={vi.fn()} />);
    fireEvent.click(screen.getByText('Clear Custom Fonts'));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('toast', {
        type: 'error',
        message: 'Failed to save font links',
      }),
    );
    expect(useSettingsStore.getState().settings.linkedFontPaths).toEqual(links);
    expect(useCustomFontStore.getState().getAllFonts()).toEqual([imported]);
    expect(deleteFont).not.toHaveBeenCalled();
  });

  it('counts timed out reads until they settle and retries failures on focus', async () => {
    const paths = ['A', 'B', 'C', 'D', 'E'].map((name) => '/fonts/' + name + '.woff2');
    const stalled = Promise.withResolvers<File>();
    const openFile = vi.fn(() => stalled.promise);
    env.appService = { isDesktopApp: true, openFile };
    vi.stubGlobal(
      'FontFace',
      class {
        async load() {}
      },
    );
    const { settings, setSettings } = useSettingsStore.getState();
    const linked = () => useCustomFontStore.getState().linkedFonts;
    setSettings({ ...settings, linkedFontPaths: paths });
    vi.useFakeTimers();
    try {
      renderHook(useLinkedFonts);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(linked().filter((f) => f.unavailable)).toHaveLength(4);
      expect(openFile).toHaveBeenCalledTimes(4);
      act(() => setSettings({ ...settings, linkedFontPaths: paths.slice(1) }));
      fireEvent.focus(window);
      expect(openFile).toHaveBeenCalledTimes(4);

      openFile.mockRejectedValueOnce(new Error('offline'));
      const file = new File([readFileSync('public/fonts/InterVariable.woff2')], 'Inter.woff2');
      await act(async () => stalled.resolve(file));
      expect(
        linked()
          .filter((f) => f.loaded)
          .map((f) => f.path),
      ).toEqual(paths.slice(1, 4));
      expect(linked().at(-1)?.unavailable).toBe(true);
      const retry = Promise.withResolvers<File>();
      openFile.mockReturnValueOnce(retry.promise);
      fireEvent.focus(window);
      expect(openFile).toHaveBeenCalledTimes(6);
      expect(linked().at(-1)?.unavailable).toBe(false);
      await act(async () => retry.resolve(file));
      expect(linked().every((f) => f.loaded)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps linked files separate from imports, including missing files and unusual paths', async () => {
    const path = '/font\ncollection/Inter\nRegular.woff2';
    const missing = '/fonts/Moved.ttf';
    const file = new File([readFileSync('public/fonts/InterVariable.woff2')], 'Inter.woff2');
    const deleteFont = vi.fn();
    const shared = Promise.withResolvers<File>();
    const openFile = vi.fn(async (name: string) => {
      if (name === path) return file;
      return shared.promise;
    });
    env.appService = {
      isDesktopApp: true,
      osPlatform: 'linux',
      resolveFilePath: async () => '/data',
      openFile,
      deleteFont,
      saveSettings: vi.fn(),
    };
    env.envConfig = { getAppService: async () => env.appService };
    selectFiles.mockResolvedValue({ files: [{ path: missing }, { path }] });
    vi.stubGlobal(
      'FontFace',
      class {
        async load() {}
      },
    );
    useCustomFontStore.setState({ fonts: [], linkedFonts: [] });
    renderHook(useLinkedFonts);
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Use Fonts in Place'));
    const store = useCustomFontStore.getState;
    await waitFor(() => expect(store().getFontFamilies()).toEqual(['Inter Regular']));
    expect(store().getLoadedFonts()[0]!.path).toBe(path);
    shared.reject(new Error('missing'));
    await screen.findByText('Moved.ttf (Unavailable)');
    expect(store().linkedFonts.map((font) => font.path)).toEqual([missing, path]);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const url = store().getLoadedFonts()[0]!.blobUrl;
    fireEvent.click(screen.getByRole('button', { name: 'Unlink Moved.ttf' }));
    await waitFor(() => expect(store().linkedFonts).toHaveLength(1));
    expect(store().getLoadedFonts()[0]!.blobUrl).toBe(url);
    expect(revoke).not.toHaveBeenCalledWith(url);
    expect(store().getAllFonts()).toEqual([]);

    const loading = Promise.withResolvers<File>();
    openFile.mockReturnValueOnce(loading.promise);
    selectFiles.mockResolvedValue({ files: [{ path: '/fonts/Other.woff2' }] });
    fireEvent.click(screen.getByText('Use Fonts in Place'));
    await waitFor(() => expect(openFile).toHaveBeenCalledWith('/fonts/Other.woff2', 'None'));
    render(<DialogMenu bookKey='' activePanel='Font' onReset={vi.fn()} />);
    fireEvent.click(screen.getByText('Clear Custom Fonts'));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith(url));
    await act(async () => loading.resolve(file));
    expect(store().linkedFonts).toEqual([]);
    expect(useSettingsStore.getState().settings.customFonts).toBeUndefined();
    expect(useSettingsStore.getState().settings.linkedFontPaths).toEqual([]);
    expect(deleteFont).not.toHaveBeenCalled();
  });

  // Issue #7671: a replica pull starts by reloading the font store from
  // settings. Window focus triggers one, and closing the file picker
  // focuses the window, so a pull can land while a multi-file import is
  // still running. Fonts added before it must already be in settings, or
  // the reload drops them: their files and cloud copies stay behind, and
  // deleting the family later leaves them there.
  it('keeps every imported font when a sync pull reloads the store mid-import', async () => {
    const files = ['OpenDyslexic-Bold.otf', 'OpenDyslexic-Regular.otf'];
    const appService = {
      importFont: vi.fn(async (file: string) => {
        if (file === files[1]) {
          await useCustomFontStore.getState().loadCustomFonts(env.envConfig as never);
        }
        const name = file.replace(/^OpenDyslexic-|\.otf$/g, '');
        return {
          path: `${name}/${file}`,
          bundleDir: name,
          contentId: `hash-${name}`,
          byteSize: 4,
          name: `OpenDyslexic ${name}`,
          family: 'OpenDyslexic',
          style: 'normal',
          weight: name === 'Bold' ? 700 : 400,
          variable: false,
        };
      }),
      openFile: vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(4) })),
      saveSettings: vi.fn(async () => {}),
    };
    env.appService = appService;
    env.envConfig = { getAppService: async () => appService };
    useSettingsStore.setState({
      settings: {
        globalViewSettings: { defaultFont: 'Sans-serif', serifFont: '', sansSerifFont: '' },
        customFonts: [],
      } as unknown as SystemSettings,
    });
    useCustomFontStore.setState({ fonts: [] });
    selectFiles.mockResolvedValue({ files: files.map((path) => ({ path })) });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Import Font'));

    await waitFor(() => expect(appService.importFont).toHaveBeenCalledTimes(2));
    const expected = ['OpenDyslexic Bold', 'OpenDyslexic Regular'];
    await waitFor(() =>
      expect(useSettingsStore.getState().settings.customFonts?.map((f) => f.name)).toEqual(
        expected,
      ),
    );
    expect(useCustomFontStore.getState().fonts.map((f) => f.name)).toEqual(expected);
  });
});
