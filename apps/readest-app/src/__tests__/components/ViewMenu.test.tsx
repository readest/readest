// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslationFunc } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import ja from '../../../public/locales/ja/translation.json';

import ViewMenu from '@/app/reader/components/ViewMenu';

const mockView = {
  book: { dir: undefined as string | undefined },
  renderer: {
    setAttribute: vi.fn(),
    setStyles: undefined,
  },
};

const mockBookData = {
  isFixedLayout: true,
  book: { format: 'PDF' },
  bookDoc: {
    dir: undefined as string | undefined,
    rendition: { layout: 'pre-paginated' },
    sections: [{ pageSpread: '' }],
  },
};

const currentViewSettings = {
  scrolled: false,
  scrolledDirection: 'vertical',
  webtoonMode: false,
  paragraphMode: { enabled: false },
  zoomLevel: 100,
  contrast: 100,
  lastContrast: undefined as number | undefined,
  zoomMode: 'fit-page',
  spreadMode: 'auto',
  keepCoverSpread: true,
  invertImgColorInDark: false,
  applyThemeToPDF: false,
  trimPDFMargins: false,
  pdfCrop: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, mirror: false },
  vertical: false,
  writingMode: 'auto',
};

const mockRecreateViewer = vi.fn();
const mockSetOcrEnabled = vi.fn();
const mockSetOcrLanguage = vi.fn();
const mockViewState = { ocrEnabled: false, ocrLanguage: '' };
const mockSaveViewSettings = vi.fn().mockResolvedValue(undefined);
const mockAppService = {
  appPlatform: 'web',
  hasWindow: false,
  hasAmbientLightSensor: false,
  supportsCanvasContext2DFilter: true,
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: mockAppService,
  }),
}));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));
vi.mock('@/store/themeStore', () => {
  const useThemeStore = () => ({
    themeMode: 'auto',
    isDarkMode: false,
    setThemeMode: vi.fn(),
  });
  useThemeStore.getState = () => ({ isIPhoneDuo: false, duoFold: null });
  return { useThemeStore };
});
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => mockView,
    getViewSettings: () => currentViewSettings,
    getViewState: () => mockViewState,
    getProgress: () => null,
    setViewSettings: vi.fn(),
    setOcrEnabled: mockSetOcrEnabled,
    setOcrLanguage: mockSetOcrLanguage,
    recreateViewer: mockRecreateViewer,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => ({}),
    getBookData: () => mockBookData,
  })),
}));
vi.mock('@/store/settingsStore', () => {
  const useSettingsStore = () => ({
    setSettingsDialogOpen: vi.fn(),
    setSettingsDialogBookKey: vi.fn(),
  });
  useSettingsStore.getState = () => ({ settings: { alwaysShowStatusBar: false } });
  return { useSettingsStore };
});
const mockTranslateRef = vi.hoisted(() => ({
  fn: ((key: string) => key) as TranslationFunc,
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => mockTranslateRef.fn,
}));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
}));
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (...args: unknown[]) => mockSaveViewSettings(...args),
}));
vi.mock('@/components/vocabulary/VocabularyDialog', () => ({
  setVocabularyDialogVisible: vi.fn(),
}));
vi.mock('@/services/constants', () => ({
  MAX_ZOOM_LEVEL: 200,
  MIN_ZOOM_LEVEL: 50,
  ZOOM_STEP: 10,
  MAX_CONTRAST: 200,
  MIN_CONTRAST: 50,
  CONTRAST_STEP: 10,
  TRANSLATED_LANGS: {
    en: 'English',
    es: 'Español',
    ja: '日本語',
    'zh-CN': '简体中文',
  },
}));
vi.mock('@/utils/style', () => ({ getStyles: vi.fn() }));
vi.mock('@/utils/nav', () => ({ navigateToLogin: vi.fn() }));
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({ applyPageTurnAttributes: vi.fn() }));
vi.mock('@/utils/config', () => ({ getMaxInlineSize: () => 720 }));
vi.mock('@/utils/ambientLight', () => ({ nextThemeMode: (mode: string) => mode }));
vi.mock('@/utils/window', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/window')>()),
  tauriHandleToggleFullScreen: vi.fn(),
}));

describe('ViewMenu fullscreen', () => {
  const requestFullscreen = vi.fn();

  const stubFullscreenApi = (enabled: boolean) => {
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: enabled });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: requestFullscreen,
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    requestFullscreen.mockResolvedValue(undefined);
    stubFullscreenApi(true);
  });

  afterEach(() => {
    cleanup();
    mockAppService.appPlatform = 'web';
  });

  it('offers Fullscreen in a web browser and enters it on tap (#6892)', async () => {
    const closeMenu = vi.fn();
    render(<ViewMenu bookKey='book-1' setIsDropdownOpen={closeMenu} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Fullscreen' }));

    await waitFor(() => expect(requestFullscreen).toHaveBeenCalledOnce());
    expect(closeMenu).toHaveBeenCalledWith(false);
  });

  it('hides Fullscreen in browsers without the Fullscreen API', () => {
    stubFullscreenApi(false);
    render(<ViewMenu bookKey='book-1' />);

    expect(screen.queryByRole('menuitem', { name: 'Fullscreen' })).toBeNull();
  });

  it('hides Fullscreen in native mobile webviews', () => {
    mockAppService.appPlatform = 'tauri';
    render(<ViewMenu bookKey='book-1' />);

    expect(screen.queryByRole('menuitem', { name: 'Fullscreen' })).toBeNull();
  });
});

describe('ViewMenu right-to-left pages toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSaveViewSettings.mockResolvedValue(undefined);
    mockView.book.dir = undefined;
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.dir = undefined;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
    currentViewSettings.writingMode = 'auto';
    currentViewSettings.vertical = false;
    mockViewState.ocrEnabled = false;
  });

  afterEach(() => {
    cleanup();
  });

  it('shows the toggle for fixed-layout books', () => {
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.getByText('Right-to-Left Pages')).toBeTruthy();
  });

  it('hides the toggle for reflowable books', () => {
    mockBookData.isFixedLayout = false;
    mockBookData.bookDoc.rendition = { layout: 'reflowable' };

    render(<ViewMenu bookKey='book-1' />);
    expect(screen.queryByText('Right-to-Left Pages')).toBeNull();
  });

  it('switches an LTR book to RTL page order and recreates the viewer', async () => {
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByText('Right-to-Left Pages'));

    await waitFor(() => {
      expect(mockSaveViewSettings).toHaveBeenCalledWith(
        expect.anything(),
        'book-1',
        'writingMode',
        'horizontal-rl',
        true,
      );
      expect(mockView.book.dir).toBe('rtl');
      expect(mockRecreateViewer).toHaveBeenCalledWith(expect.anything(), 'book-1');
    });
  });

  it('switches a native RTL book back to LTR page order', async () => {
    mockBookData.bookDoc.dir = 'rtl';
    mockView.book.dir = 'rtl';

    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByText('Right-to-Left Pages'));

    await waitFor(() => {
      expect(mockSaveViewSettings).toHaveBeenCalledWith(
        expect.anything(),
        'book-1',
        'writingMode',
        'horizontal-tb',
        true,
      );
      expect(mockView.book.dir).toBe('ltr');
      expect(mockRecreateViewer).toHaveBeenCalledWith(expect.anything(), 'book-1');
    });
  });

  it('closes the menu when toggling text recognition', () => {
    const setIsDropdownOpen = vi.fn();

    const { rerender } = render(
      <ViewMenu bookKey='book-1' setIsDropdownOpen={setIsDropdownOpen} />,
    );

    fireEvent.click(screen.getByRole('menuitem', { name: 'Recognize Text - OFF' }));

    expect(mockSetOcrEnabled).toHaveBeenCalledWith('book-1', true);
    expect(setIsDropdownOpen).toHaveBeenCalledWith(false);
    mockViewState.ocrEnabled = true;
    rerender(<ViewMenu bookKey='book-1' setIsDropdownOpen={setIsDropdownOpen} />);
    expect(screen.getByRole('menuitem', { name: 'Recognize Text - ON' })).toBeTruthy();
  });
});

describe('ViewMenu gapless scrolling (#7219)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentViewSettings.scrolled = true;
    currentViewSettings.scrolledDirection = 'horizontal';
    currentViewSettings.webtoonMode = false;
    currentViewSettings.zoomLevel = 100;
    mockBookData.isFixedLayout = true;
  });

  afterEach(() => {
    cleanup();
    currentViewSettings.scrolled = false;
    currentViewSettings.scrolledDirection = 'vertical';
    currentViewSettings.webtoonMode = false;
  });

  it('removes the page gap without changing horizontal scrolling', () => {
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByText('Webtoon Mode'));

    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('scroll-gap', '0');
    expect(currentViewSettings.scrolledDirection).toBe('horizontal');
    expect(currentViewSettings.webtoonMode).toBe(true);
  });

  it('keeps pages gapless when switching from vertical to horizontal scrolling', () => {
    currentViewSettings.scrolledDirection = 'vertical';
    currentViewSettings.webtoonMode = true;
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByTitle('Horizontal Scrolling'));

    expect(currentViewSettings.scrolledDirection).toBe('horizontal');
    expect(currentViewSettings.webtoonMode).toBe(true);
    expect(mockView.renderer.setAttribute).not.toHaveBeenCalledWith('scroll-gap', '4');
  });

  it('still enters vertical scrolling when enabled from paginated reading', () => {
    currentViewSettings.scrolled = false;
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByText('Webtoon Mode'));

    expect(currentViewSettings.scrolled).toBe(true);
    expect(currentViewSettings.scrolledDirection).toBe('vertical');
    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('scroll-gap', '0');
  });
});

// Menu rows and separators in document order: 'hr' for a separator, else the
// row's label (shortcut hints stripped).
const menuSequence = () =>
  Array.from(document.querySelectorAll('hr, [role="menuitem"], [role="none"]')).map((el) =>
    el.tagName === 'HR' ? 'hr' : (el.textContent ?? '').replace(/Shift\+\w$/, '').trim(),
  );

describe('ViewMenu layout', () => {
  beforeEach(() => {
    currentViewSettings.scrolled = false;
    currentViewSettings.scrolledDirection = 'vertical';
    currentViewSettings.spreadMode = 'auto';
    currentViewSettings.keepCoverSpread = true;
    mockBookData.isFixedLayout = true;
    mockBookData.book.format = 'PDF';
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
  });

  afterEach(() => {
    cleanup();
  });

  it('drops Paragraph and Speed Reading modes for fixed-layout books', () => {
    mockBookData.book.format = 'CBZ';
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.queryByText('Paragraph Mode')).toBeNull();
    expect(screen.queryByText('Speed Reading Mode')).toBeNull();
  });

  it('keeps Speed Reading for a PDF, read in its pages (#8182)', () => {
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.queryByText('Paragraph Mode')).toBeNull();
    expect(screen.getByText('Speed Reading Mode')).toBeTruthy();
  });

  it('keeps Paragraph and Speed Reading modes for reflowable books', () => {
    mockBookData.isFixedLayout = false;
    mockBookData.bookDoc.rendition = { layout: 'reflowable' };
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.getByText('Paragraph Mode')).toBeTruthy();
    expect(screen.getByText('Speed Reading Mode')).toBeTruthy();
    expect(screen.queryByText('Trim White Margins')).toBeNull();
  });

  it.each([
    'Vertical Scrolling',
    'Horizontal Scrolling',
  ])('disables Separate Cover Page in %s mode (#7129)', (layout) => {
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByTitle(layout));

    const separateCoverButton = screen.getByText('Separate Cover Page').closest('button');
    expect(separateCoverButton?.disabled).toBe(true);
  });

  it('groups PDF margin trimming with the reading modes above sync', () => {
    render(<ViewMenu bookKey='book-1' />);
    const seq = menuSequence();
    const autoScroll = seq.indexOf('Auto Scroll');
    expect(seq.slice(autoScroll, autoScroll + 9)).toEqual([
      'Auto Scroll',
      'Apply Theme Colors',
      'hr',
      'Split Wide Pages',
      'Webtoon Mode',
      'Trim White Margins',
      'Speed Reading Mode',
      'hr',
      'Sign in to Sync',
    ]);
  });
});

describe('ViewMenu Trim White Margins (#4021)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
  });

  afterEach(() => {
    cleanup();
    mockBookData.book.format = 'PDF';
  });

  // Each format keeps its own setting: comics have one from before PDFs did.
  it.each([
    ['PDF', 'trimPDFMargins'],
    ['CBZ', 'trimComicMargins'],
  ])('turns it on for a %s', (format, key) => {
    mockBookData.book.format = format;
    render(<ViewMenu bookKey='book-1' />);
    fireEvent.click(screen.getByText('Trim White Margins'));
    expect(mockSaveViewSettings).toHaveBeenCalledWith({}, 'book-1', key, true, true, false);
  });
});

describe('ViewMenu custom PDF crop (#4021)', () => {
  const crop = { enabled: false, top: 0.1, right: 0.1, bottom: 0.1, left: 0.1, mirror: false };

  beforeEach(() => {
    vi.clearAllMocks();
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
    Object.assign(currentViewSettings, { pdfCrop: crop, trimPDFMargins: false });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    mockBookData.book.format = 'PDF';
    Object.assign(currentViewSettings, {
      pdfCrop: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, mirror: false },
      trimPDFMargins: false,
    });
  });

  it('offers the custom crop button alongside Trim White Margins for PDFs only', () => {
    mockBookData.book.format = 'CBZ';
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.queryByRole('button', { name: 'Edit Crop Area' })).toBeNull();
  });

  it('opens the crop overlay from the Edit Crop Area button without toggling auto trim', () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const closeMenu = vi.fn();
    render(<ViewMenu bookKey='book-1' setIsDropdownOpen={closeMenu} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Crop Area' }));
    expect(dispatch).toHaveBeenCalledWith('open-pdf-crop', { bookKey: 'book-1' });
    expect(closeMenu).toHaveBeenCalledWith(false);
    expect(mockSaveViewSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['on', 'OFF', false],
    ['off', 'ON', true],
  ])('turns trimming %s inside a crop, and leaves the crop alone', (_name, shown, trim) => {
    Object.assign(currentViewSettings, {
      pdfCrop: { ...crop, enabled: true },
      trimPDFMargins: trim,
    });
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.getByRole('menuitem', { name: `Trim White Margins - ${shown}` })).toBeTruthy();

    fireEvent.click(screen.getByText('Trim White Margins'));
    expect(mockSaveViewSettings.mock.calls).toEqual([
      [{}, 'book-1', 'trimPDFMargins', !trim, true, false],
    ]);
  });
});

describe('ViewMenu Split Wide Pages (#9233)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
    mockBookData.book.format = 'CBZ';
  });

  afterEach(() => {
    cleanup();
    mockBookData.book.format = 'PDF';
    currentViewSettings.scrolled = false;
  });

  it.each([
    ['CBZ', true, false],
    ['CBZ', false, true],
    ['PDF', true, true],
    ['PDF', false, false],
  ])('switches it for a %s (%s, scrolled: %s)', (format, split, scrolled) => {
    mockBookData.book.format = format;
    currentViewSettings.scrolled = scrolled;
    Object.assign(currentViewSettings, { splitWidePages: !split });
    render(<ViewMenu bookKey='book-1' />);
    fireEvent.click(screen.getByText('Split Wide Pages'));
    expect(mockSaveViewSettings).toHaveBeenCalledWith(
      {},
      'book-1',
      'splitWidePages',
      split,
      true,
      false,
    );
  });

  it('is left out in horizontal scrolling', () => {
    currentViewSettings.scrolled = true;
    Object.assign(currentViewSettings, { scrolledDirection: 'horizontal' });
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.queryByText('Split Wide Pages')).toBeNull();
    Object.assign(currentViewSettings, { scrolledDirection: 'vertical' });
  });
});

describe('ViewMenu Panel View (#9249)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
    mockBookData.book.format = 'CBZ';
    currentViewSettings.scrolled = false;
  });

  afterEach(() => {
    cleanup();
    mockBookData.book.format = 'PDF';
    Object.assign(currentViewSettings, { panelView: false });
  });

  it('switches it for a comic read page by page', () => {
    Object.assign(currentViewSettings, { panelView: false });
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.getByTitle('Auto Spread')).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByText('Panel View'));
    const saved = [{}, 'book-1', 'panelView', true, true, false];
    expect(mockSaveViewSettings).toHaveBeenCalledWith(...saved);
  });

  it('has no two-page spread to choose while it is on', () => {
    Object.assign(currentViewSettings, { panelView: true });
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.getByTitle('Auto Spread')).toHaveProperty('disabled', true);
  });

  it.each([
    ['PDF', false],
    ['CBZ', true],
  ])('is left out for a %s (scrolled: %s)', (format, scrolled) => {
    mockBookData.book.format = format;
    currentViewSettings.scrolled = scrolled;
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.queryByText('Panel View')).toBeNull();
    currentViewSettings.scrolled = false;
  });
});

// #7575: in paginated mode Auto Scroll wipes each page in, down horizontal
// lines and across vertical ones. Fixed-layout books keep it scrolled-only.
describe('ViewMenu Auto Scroll in paginated mode (#7575)', () => {
  // A disabled MenuItem drops its menuitem role, so find it by its label.
  const autoScrollItem = () => screen.getByText('Auto Scroll').closest('button')!;

  beforeEach(() => {
    vi.clearAllMocks();
    currentViewSettings.scrolled = false;
    currentViewSettings.vertical = false;
    mockBookData.isFixedLayout = false;
    mockBookData.bookDoc.rendition = { layout: 'reflowable' };
  });

  afterEach(() => {
    cleanup();
    currentViewSettings.vertical = false;
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
  });

  it('offers Auto Scroll for a paginated horizontal book', () => {
    render(<ViewMenu bookKey='book-1' />);
    expect(autoScrollItem().disabled).toBe(false);
  });

  it('offers Auto Scroll for a paginated vertical book', () => {
    currentViewSettings.vertical = true;
    render(<ViewMenu bookKey='book-1' />);
    expect(autoScrollItem().disabled).toBe(false);
  });

  it('keeps Auto Scroll scrolled-only for fixed-layout books', () => {
    mockBookData.isFixedLayout = true;
    render(<ViewMenu bookKey='book-1' />);
    expect(autoScrollItem().disabled).toBe(true);
  });
});

// #8379: a resize changes a manual zoom's level while the glyphs keep their
// size. An open menu shows the new level and steps from it.
describe('ViewMenu zoom after a resize', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentViewSettings.zoomLevel = 150;
  });

  afterEach(() => {
    cleanup();
    currentViewSettings.zoomLevel = 100;
  });

  it('steps from the zoom level a resize left', () => {
    const { rerender } = render(<ViewMenu bookKey='book-1' />);
    expect(screen.getByTitle('Reset Zoom').textContent).toBe('150%');

    // The reader store re-renders the open menu with the held zoom.
    currentViewSettings.zoomLevel = 187.5;
    rerender(<ViewMenu bookKey='book-1' />);
    expect(screen.getByTitle('Reset Zoom').textContent).toBe('188%');

    fireEvent.click(screen.getByTitle('Zoom In'));
    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('scale-factor', 197.5);
  });
});

describe('ViewMenu Fit Height (#9246)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
  });

  afterEach(() => {
    cleanup();
    currentViewSettings.zoomMode = 'fit-page';
    currentViewSettings.scrolled = false;
  });

  it('fits the page to the height and keeps the choice with the book', () => {
    render(<ViewMenu bookKey='book-1' />);
    fireEvent.click(screen.getByTitle('Fit Height'));
    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('zoom', 'fit-height');
    expect(mockSaveViewSettings).toHaveBeenCalledWith(
      expect.anything(),
      'book-1',
      'zoomMode',
      'fit-height',
      true,
      false,
    );
  });

  it('is left out while scrolling, where a page is never fitted to the height', () => {
    currentViewSettings.scrolled = true;
    render(<ViewMenu bookKey='book-1' />);
    expect(screen.queryByTitle('Fit Height')).toBeNull();
  });
});

describe('ViewMenu contrast comparison (#9248)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
    currentViewSettings.contrast = 150;
    mockSaveViewSettings.mockImplementation(async (_env, _bookKey, key, value) => {
      Object.assign(currentViewSettings, { [key]: value });
    });
  });

  afterEach(() => {
    cleanup();
    mockSaveViewSettings.mockReset().mockResolvedValue(undefined);
    currentViewSettings.contrast = 100;
    currentViewSettings.lastContrast = undefined;
  });

  const contrastButton = () =>
    screen.getByRole('button', { name: /^\d+%$/, description: /Contrast/ });

  it('switches between 100% and the last contrast', () => {
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(contrastButton());
    expect(contrastButton().textContent).toBe('100%');
    expect(currentViewSettings.contrast).toBe(100);
    expect(contrastButton().title).toBe('Contrast 150%');

    fireEvent.click(contrastButton());
    expect(contrastButton().textContent).toBe('150%');
    expect(currentViewSettings.contrast).toBe(150);
    expect(contrastButton().title).toBe('Reset Contrast');
  });

  it('brings the last contrast back after the menu was closed', () => {
    render(<ViewMenu bookKey='book-1' />);
    fireEvent.click(contrastButton());
    cleanup();

    render(<ViewMenu bookKey='book-1' />);
    fireEvent.click(contrastButton());
    expect(currentViewSettings.contrast).toBe(150);
  });

  it('steps from the contrast the page shows', () => {
    render(<ViewMenu bookKey='book-1' />);
    fireEvent.click(contrastButton());

    fireEvent.click(screen.getByTitle('Increase Contrast'));
    expect(contrastButton().textContent).toBe('110%');
    expect(currentViewSettings.contrast).toBe(110);
  });

  it('stays at 100% when the contrast was never changed', () => {
    currentViewSettings.contrast = 100;
    render(<ViewMenu bookKey='book-1' />);
    fireEvent.click(contrastButton());

    expect(contrastButton().textContent).toBe('100%');
    expect(contrastButton().title).toBe('Reset Contrast');
    expect(mockSaveViewSettings).not.toHaveBeenCalled();
  });
});

describe('ViewMenu contrast control translation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
  });

  afterEach(() => {
    cleanup();
    mockTranslateRef.fn = (key) => key;
  });

  it('uses the control context for the Contrast tooltip in Japanese', async () => {
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: 'ja',
      keySeparator: false,
      nsSeparator: false,
      interpolation: { escapeValue: false },
      resources: { ja: { translation: ja } },
    });
    mockTranslateRef.fn = (key, options) => i18n.t(key, { defaultValue: key, ...options });

    render(<ViewMenu bookKey='book-1' />);

    expect(screen.getByTitle('コントラスト')).toBeTruthy();
  });
});

describe('ViewMenu fit in vertical scrolling (#9247)', () => {
  const button = (title: string) => screen.getByTitle(title);
  const isShown = (title: string) => button(title).className.split(' ').includes('bg-base-300/75');
  const savedZooms = () =>
    mockSaveViewSettings.mock.calls
      .filter((call) => call[2] === 'zoomLevel')
      .map((call) => call[3]);

  beforeEach(() => {
    vi.clearAllMocks();
    mockBookData.isFixedLayout = true;
    mockBookData.bookDoc.rendition = { layout: 'pre-paginated' };
    Object.assign(currentViewSettings, { scrolled: true, scrolledZoomMode: 'fit-width' });
  });

  afterEach(() => {
    cleanup();
    Object.assign(currentViewSettings, {
      scrolled: false,
      scrolledDirection: 'vertical',
      webtoonMode: false,
      zoomMode: 'fit-page',
      scrolledZoomMode: undefined,
      zoomLevel: 100,
    });
  });

  it('shows and saves a fit of its own, and leaves the one of paged reading', () => {
    render(<ViewMenu bookKey='book-1' />);
    expect(isShown('Fit Width')).toBe(true);
    expect(isShown('Fit Page')).toBe(false);

    fireEvent.click(button('Fit Page'));

    expect(isShown('Fit Page')).toBe(true);
    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('scroll-zoom', 'fit-page');
    expect(mockSaveViewSettings.mock.calls).toEqual([
      [{}, 'book-1', 'scrolledZoomMode', 'fit-page', true, false],
    ]);
  });

  it('shows and saves the fit of paged reading in paged reading', () => {
    currentViewSettings.scrolled = false;
    render(<ViewMenu bookKey='book-1' />);
    expect(isShown('Fit Page')).toBe(true);

    fireEvent.click(button('Fit Width'));

    expect(mockSaveViewSettings.mock.calls.map((call) => call[2])).toEqual(['zoomMode']);
  });

  // The strip always fills the view across its reading axis there, so a fit
  // chosen in these modes only changed paged reading behind the reader's back.
  it.each([
    ['horizontal scrolling', { scrolledDirection: 'horizontal' }],
    ['Webtoon Mode', { webtoonMode: true }],
  ])('offers no fit in %s (#9592)', (_name, settings) => {
    Object.assign(currentViewSettings, settings);
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(button('Fit Width'));

    expect(mockSaveViewSettings).not.toHaveBeenCalled();
    for (const title of ['Fit Page', 'Fit Width']) {
      expect(isShown(title)).toBe(false);
      expect((button(title) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  // The zoom level is relative to the fit: at 200%, Fit Width used to show a
  // page twice as wide as the window.
  it.each([
    ['paged reading', false, 'zoom', 'Fit Width', 'fit-width'],
    ['paged reading', false, 'zoom', 'Fit Height', 'fit-height'],
    ['vertical scrolling', true, 'scroll-zoom', 'Fit Page', 'fit-page'],
  ])('fits a page zoomed by hand in %s (#9592)', (_name, scrolled, attr, title, fit) => {
    Object.assign(currentViewSettings, { scrolled, zoomLevel: 200 });
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(button(title));

    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('scale-factor', 100);
    expect(savedZooms()).toEqual([100]);
    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith(attr, fit);
    expect(isShown(title)).toBe(true);
  });

  it('shows no fit for a page zoomed by hand, and goes back to the same one (#9592)', () => {
    currentViewSettings.zoomLevel = 200;
    render(<ViewMenu bookKey='book-1' />);
    expect(isShown('Fit Width')).toBe(false);

    fireEvent.click(button('Fit Width'));

    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('scale-factor', 100);
    expect(savedZooms()).toEqual([100]);
    expect(isShown('Fit Width')).toBe(true);
  });
});
