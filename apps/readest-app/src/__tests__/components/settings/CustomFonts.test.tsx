// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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
// They come from the web.
vi.mock('@/styles/fonts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/styles/fonts')>()),
  mountAdditionalFonts: vi.fn(),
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

import CustomFonts from '@/components/settings/CustomFonts';
import FontPanel from '@/components/settings/FontPanel';
import DialogMenu from '@/components/settings/DialogMenu';
import { useCustomFontStore } from '@/store/customFontStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTransferStore } from '@/store/transferStore';
import { saveViewSettings } from '@/helpers/settings';
import { queueReplicaBinaryDownload } from '@/services/sync/replicaBinaryUpload';
import { runFileFontDownload } from '@/services/sync/file/runLibrarySync';
import { DEFAULT_BOOK_FONT } from '@/services/constants';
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
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.mocked(saveViewSettings).mockReset();
  localStorage.clear();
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

// Issue #9745: a Chinese font picked here became the Serif or Sans-Serif font
// too, and drew the English text.
describe('CustomFonts for CJK text', () => {
  const inter = cloudFont({ unavailable: undefined });
  // Not a name that the CJK Font menu knows as a CJK font.
  const plane2 = { ...inter, id: 'plane-2', name: 'Plane 2', family: 'Plane 2' };
  const saved = () => vi.mocked(saveViewSettings).mock.calls.map(([, , key, font]) => [key, font]);

  it('sets the CJK font only once that is chosen', () => {
    useCustomFontStore.setState({ fonts: [inter, plane2] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} hasCJKFont />);

    fireEvent.click(screen.getByText('Inter'));
    fireEvent.click(screen.getByRole('radio', { name: 'CJK Font' }));
    fireEvent.click(screen.getByText('Plane 2'));
    fireEvent.click(screen.getByRole('radio', { name: 'Sans-Serif Font' }));
    fireEvent.click(screen.getByText('Inter'));

    expect(saved()).toEqual([
      ['sansSerifFont', 'Inter'],
      ['defaultCJKFont', 'Plane 2'],
      ['sansSerifFont', 'Inter'],
    ]);
  });

  it('is not offered where the Font panel has no CJK font', () => {
    useCustomFontStore.setState({ fonts: [inter] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('keeps a pick that is still downloading when the CJK font is picked meanwhile', async () => {
    let finishDownload: (done: boolean) => void = () => {};
    vi.mocked(runFileFontDownload).mockReturnValueOnce(
      new Promise((resolve) => {
        finishDownload = resolve;
      }),
    );
    useCustomFontStore.setState({ fonts: [cloudFont(), plane2] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} hasCJKFont />);

    fireEvent.click(screen.getByText('Inter'));
    fireEvent.click(screen.getByRole('radio', { name: 'CJK Font' }));
    fireEvent.click(screen.getByText('Plane 2'));
    finishDownload(true);

    await waitFor(() =>
      expect(saved()).toEqual([
        ['defaultCJKFont', 'Plane 2'],
        ['sansSerifFont', 'Inter'],
      ]),
    );
  });

  it('shows progress for a font of each while both are downloading', async () => {
    vi.mocked(runFileFontDownload)
      .mockReturnValueOnce(new Promise(() => {}))
      .mockReturnValueOnce(new Promise(() => {}));
    const cloudPlane2 = { ...plane2, contentId: 'hash-plane-2', unavailable: true };
    useCustomFontStore.setState({ fonts: [cloudFont(), cloudPlane2] });
    render(<CustomFonts bookKey='' onBack={vi.fn()} hasCJKFont />);

    fireEvent.click(screen.getByText('Inter'));
    fireEvent.click(screen.getByRole('radio', { name: 'CJK Font' }));
    fireEvent.click(screen.getByText('Plane 2'));

    expect(screen.getAllByRole('status', { name: 'Downloading…' })).toHaveLength(2);
  });

  it('shows the pick in the Font panel, whatever the font is called', async () => {
    const { saveViewSettings: save } =
      await vi.importActual<typeof import('@/helpers/settings')>('@/helpers/settings');
    vi.mocked(saveViewSettings).mockImplementation(save);
    env.envConfig = { getAppService: async () => ({ saveSettings: vi.fn() }) };
    localStorage.setItem('i18nextLng', 'zh-CN');
    useSettingsStore.setState({
      settings: { globalViewSettings: { ...DEFAULT_BOOK_FONT } } as unknown as SystemSettings,
      fontPanelView: 'main-fonts',
    });
    useCustomFontStore.setState({ fonts: [plane2] });
    render(<FontPanel bookKey='' onRegisterReset={vi.fn()} />);
    const shown = (id: string) =>
      document.querySelector(`[data-setting-id="settings.font.${id}"] button`)?.textContent;

    fireEvent.click(screen.getByText('Manage Fonts'));
    fireEvent.click(screen.getByRole('radio', { name: 'CJK Font' }));
    fireEvent.click(screen.getByText('Plane 2'));
    fireEvent.click(screen.getByText('Font'));

    expect(shown('cjkFont')).toBe('Plane 2');
    expect(shown('serifFont')).toBe(DEFAULT_BOOK_FONT.serifFont);
  });
});

// Issue #9944: a download goes on while Custom Fonts is closed.
describe('CustomFonts closed during a download', () => {
  const finish: Record<string, (ok: boolean) => void> = {};
  const lora = cloudFont({ id: 'lora', contentId: 'hash-lora', name: 'Lora', family: 'Lora' });
  const current = () => useSettingsStore.getState().settings.globalViewSettings;
  const openCustomFonts = () => fireEvent.click(screen.getByText('Manage Fonts'));
  const back = () => fireEvent.click(screen.getByText('Font'));
  const finishDownload = (font: CustomFont) => act(async () => finish[font.contentId!]!(true));

  beforeEach(async () => {
    const { saveViewSettings: save } =
      await vi.importActual<typeof import('@/helpers/settings')>('@/helpers/settings');
    vi.mocked(saveViewSettings).mockImplementation(save);
    vi.mocked(runFileFontDownload).mockImplementation(
      (_env, font) => new Promise((resolve) => (finish[font.contentId!] = resolve)),
    );
    env.envConfig = { getAppService: async () => ({ saveSettings: vi.fn() }) };
    localStorage.setItem('i18nextLng', 'zh-CN');
    useSettingsStore.setState({
      settings: { globalViewSettings: { ...DEFAULT_BOOK_FONT } } as unknown as SystemSettings,
      fontPanelView: 'main-fonts',
    });
    useCustomFontStore.setState({ fonts: [cloudFont(), lora] });
    render(<FontPanel bookKey='' onRegisterReset={vi.fn()} />);
  });
  afterEach(() => vi.mocked(runFileFontDownload).mockReset().mockResolvedValue(false));

  it('sets the font once it is here', async () => {
    openCustomFonts();
    fireEvent.click(screen.getByText('Inter'));
    back();
    await finishDownload(cloudFont());
    expect(current().serifFont).toBe('Inter');
  });

  it.each([
    ['serifFont', 'Literata'],
    // Offered on every system, unlike FangSong, so the test runs on a Mac too.
    ['defaultCJKFont', 'LXGW WenKai TC'],
  ] as const)('keeps a %s chosen in the Font panel meanwhile', async (key, font) => {
    openCustomFonts();
    if (key === 'defaultCJKFont') fireEvent.click(screen.getByRole('radio', { name: 'CJK Font' }));
    fireEvent.click(screen.getByText('Inter'));
    back();
    const id = key === 'serifFont' ? 'serifFont' : 'cjkFont';
    const row = document.querySelector<HTMLElement>(`[data-setting-id="settings.font.${id}"]`)!;
    fireEvent.click(within(row).getByLabelText(font));
    expect(current()[key]).toBe(font);

    await finishDownload(cloudFont());
    expect(current()[key]).toBe(font);
  });

  it('sets the last of two fonts picked before and after it was closed', async () => {
    openCustomFonts();
    fireEvent.click(screen.getByText('Inter'));
    back();
    openCustomFonts();
    fireEvent.click(screen.getByText('Lora'));
    await finishDownload(cloudFont());
    await finishDownload(lora);
    expect(current().serifFont).toBe('Lora');
  });

  it('sets a font picked twice, of which one download failed', async () => {
    openCustomFonts();
    fireEvent.click(screen.getByText('Inter'));
    const finishFirst = finish[cloudFont().contentId!]!;
    back();
    openCustomFonts();
    fireEvent.click(screen.getByText('Inter'));
    await act(async () => finishFirst(true));
    vi.mocked(queueReplicaBinaryDownload).mockResolvedValueOnce(null);
    // Its backend, and once more for one with Sync Custom Fonts off.
    await act(async () => finish[cloudFont().contentId!]!(false));
    await act(async () => finish[cloudFont().contentId!]!(false));
    expect(current().serifFont).toBe('Inter');
  });

  it('sets the last pick when the book went from its own settings to those of all books', async () => {
    cleanup();
    vi.mocked(saveViewSettings).mockReset();
    for (const [isGlobal, font] of [
      [false, 'Inter'],
      [true, 'Lora'],
    ] as const) {
      const viewSettings = { ...DEFAULT_BOOK_FONT, isGlobal };
      useReaderStore.setState({ viewStates: { a: { viewSettings } } as never });
      const { unmount } = render(<CustomFonts bookKey='a' onBack={vi.fn()} />);
      fireEvent.click(screen.getByText(font));
      unmount();
    }
    await finishDownload(cloudFont());
    await finishDownload(lora);
    expect(vi.mocked(saveViewSettings).mock.calls.map((call) => call[3])).toEqual(['Lora']);
    useReaderStore.setState({ viewStates: {} });
  });

  it('sets nothing when a book with settings of its own was closed', async () => {
    cleanup();
    const viewSettings = { ...DEFAULT_BOOK_FONT, isGlobal: false };
    useReaderStore.setState({ viewStates: { a: { viewSettings } } as never });
    render(<CustomFonts bookKey='a' onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Inter'));
    cleanup();
    useReaderStore.setState({ viewStates: {} });
    await finishDownload(cloudFont());
    expect(current().serifFont).toBe('Bitter');
  });

  it.each(['Lora', 'Inter'])('drops an older pick after %s in another book', async (other) => {
    cleanup();
    vi.mocked(saveViewSettings).mockReset();
    const own = () => ({ viewSettings: { ...DEFAULT_BOOK_FONT, isGlobal: false } });
    useReaderStore.setState({ viewStates: { a: own(), b: own() } as never });
    const pick = (bookKey: string, font: string) => {
      const { unmount } = render(<CustomFonts bookKey={bookKey} onBack={vi.fn()} />);
      fireEvent.click(screen.getByText(font));
      unmount();
    };
    pick('a', 'Inter');
    const finishFirst = finish[cloudFont().contentId!]!;
    pick('a', 'Lora');
    pick('b', other);
    await act(async () => finishFirst(true));
    expect(vi.mocked(saveViewSettings).mock.calls.map((call) => call[3])).toEqual([]);
    useReaderStore.setState({ viewStates: {} });
  });
});

describe('CustomFonts import', () => {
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

describe('CustomFonts folders', () => {
  const folder = '/home/me/Fonts';
  const saveSettings = vi.fn(async () => {});
  const folders = () => useSettingsStore.getState().settings.fontFolders;

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
    env.appService = { selectDirectory: vi.fn(async () => folder), saveSettings };
    env.envConfig = { getAppService: async () => env.appService };
    useCustomFontStore.setState({ fonts: [], folderFonts: {} });
  });

  it('adds a folder once', async () => {
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Add Font Folder'));
    await waitFor(() => expect(folders()).toEqual([folder]));
    expect(await screen.findByText(folder)).not.toBeNull();
    // Not read yet.
    expect(screen.getByText('Loading…')).not.toBeNull();

    fireEvent.click(screen.getByText('Add Font Folder'));
    await waitFor(() => expect(env.appService['selectDirectory']).toHaveBeenCalledTimes(2));
    expect(folders()).toEqual([folder]);
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });

  it('keeps the folders when the picker is cancelled', async () => {
    env.appService['selectDirectory'] = vi.fn(async () => null);
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Add Font Folder'));
    await waitFor(() => expect(env.appService['selectDirectory']).toHaveBeenCalled());
    expect(folders()).toBeUndefined();
    expect(screen.queryByText('Font Folders')).toBeNull();
  });

  it('says which folder it cannot read, and removes a folder', async () => {
    useSettingsStore.getState().settings.fontFolders = [folder, '/Volumes/USB'];
    useCustomFontStore.setState({ folderFonts: { [folder]: [], '/Volumes/USB': null } });
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);
    expect(screen.getByText('{{count}} files')).not.toBeNull();
    expect(screen.getByText('Unavailable')).not.toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[1]!);
    await waitFor(() => expect(folders()).toEqual([folder]));
    expect(screen.queryByText('Unavailable')).toBeNull();
  });

  it('is not offered on the web', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    render(<CustomFonts bookKey='' onBack={vi.fn()} />);
    expect(screen.queryByText('Add Font Folder')).toBeNull();
  });

  it('Clear Custom Fonts lets go of the folders and deletes only imported fonts', async () => {
    const imported = cloudFont({ unavailable: undefined });
    const deleteFont = vi.fn();
    env.appService['deleteFont'] = deleteFont;
    useSettingsStore.getState().settings.fontFolders = [folder];
    useCustomFontStore.setState({
      fonts: [imported],
      folderFonts: { [folder]: [{ id: 'a', name: 'A', path: folder + '/A.ttf', loaded: true }] },
    });
    render(<DialogMenu bookKey='' activePanel='Font' onReset={vi.fn()} />);
    fireEvent.click(screen.getByText('Clear Custom Fonts'));
    await waitFor(() => expect(folders()).toEqual([]));
    await waitFor(() => expect(deleteFont).toHaveBeenCalled());
    expect(deleteFont.mock.calls).toEqual([[imported]]);
  });
});
