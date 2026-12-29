// @vitest-environment happy-dom
import { Profiler } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useBookShortcuts from '@/app/reader/hooks/useBookShortcuts';
import { eventDispatcher } from '@/utils/event';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';

// A store hook called with a selector, or without one for the whole state.
const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

const shortcutState = {
  actions: null as Record<
    string,
    ((event?: KeyboardEvent | MessageEvent) => void) | undefined
  > | null,
};

const mockView = {
  book: { dir: 'ltr' },
  prev: vi.fn(),
  next: vi.fn(),
  pan: vi.fn(),
  goToFraction: vi.fn(),
  renderer: {
    scrolled: false,
    size: 600,
    setAttribute: vi.fn(),
  },
  history: {
    back: vi.fn(),
    forward: vi.fn(),
  },
};

const currentViewState = {
  ttsEnabled: false,
  inited: true,
};

const currentBookData = {
  isFixedLayout: false,
};

const currentViewSettings = {
  scrolled: false,
  defaultFontSize: 16,
  zoomLevel: 100,
  lineHeight: 1.5,
  readingRulerEnabled: true,
  writingMode: 'horizontal-tb',
  vertical: false,
  rtl: false,
  paragraphMode: { enabled: false },
  translationOpacity: 1,
  hideEmbeddedTranslation: false,
};

// The other book in Parallel Read, which the sidebar isn't showing (#8213).
const otherBookData = { isFixedLayout: false };
const otherViewSettings = { defaultFontSize: 20, zoomLevel: 100 };

const sideBarState = {
  isSideBarPinned: false,
  isSideBarVisible: false,
  sideBarBookKey: 'book-1',
};
let currentSideBarTab = 'toc';
const mockSetHoveredBookKey = vi.fn();
const mockSetSideBarBookKey = vi.fn();
const mockSetSideBarVisible = vi.fn();
const mockSetSearchBarVisible = vi.fn();
const mockToggleSideBar = vi.fn();
const mockGetConfig = vi.fn(() => ({
  viewSettings: { sideBarTab: currentSideBarTab },
}));
const mockSetConfig = vi.fn();
const mockSetViewSettings = vi.fn();

vi.mock('@/store/readerStore', async () => {
  const { create } = await import('zustand');
  return {
    useReaderStore: create(() => ({
      viewStates: {} as Record<string, unknown>,
      getView: () => mockView,
      getViewState: () => currentViewState,
      getViewSettings: (key: string) =>
        key === 'book-2' ? otherViewSettings : currentViewSettings,
      setViewSettings: (...args: unknown[]) => mockSetViewSettings(...args),
      hoveredBookKey: '',
      setHoveredBookKey: (...args: unknown[]) => mockSetHoveredBookKey(...args),
    })),
  };
});

const mockClosePanel = vi.hoisted(() => vi.fn((_doc: Document) => true));
vi.mock('@/app/reader/utils/comicPanels', () => ({ closePanel: mockClosePanel }));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: Object.assign(
    storeHook(() => ({
      toggleSideBar: mockToggleSideBar,
      setSideBarBookKey: mockSetSideBarBookKey,
      setSideBarVisible: mockSetSideBarVisible,
      setSearchBarVisible: mockSetSearchBarVisible,
    })),
    { getState: () => sideBarState },
  ),
}));

const mockSetSettingsDialogOpen = vi.fn();
const mockSetSettingsDialogBookKey = vi.fn();
const globalViewSettings = { defaultFontSize: 16 };
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: storeHook(() => ({
    settings: { globalViewSettings },
    setSettingsDialogOpen: mockSetSettingsDialogOpen,
    setSettingsDialogBookKey: mockSetSettingsDialogBookKey,
  })),
}));

const mockSaveViewSettings = vi.fn();
const mockApplyPageTurnAttributes = vi.fn();
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({
  applyPageTurnAttributes: (...args: unknown[]) => mockApplyPageTurnAttributes(...args),
}));
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (...args: unknown[]) => mockSaveViewSettings(...args),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { appPlatform: 'web' } }),
}));

vi.mock('@/store/bookDataStore', async () => {
  const { create } = await import('zustand');
  return {
    useBookDataStore: create(() => ({
      booksData: {},
      getBookData: (key: string) => (key === 'book-2' ? otherBookData : currentBookData),
      getConfig: (...args: unknown[]) => (mockGetConfig as (...a: unknown[]) => unknown)(...args),
      setConfig: (...args: unknown[]) => mockSetConfig(...args),
    })),
  };
});

vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: storeHook(() => ({ toggleNotebook: vi.fn() })),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    safeAreaInsets: null,
  }),
}));

vi.mock('@/components/command-palette', () => ({
  useCommandPalette: () => ({
    open: vi.fn(),
  }),
}));

vi.mock('@/hooks/useShortcuts', () => ({
  default: (actions: typeof shortcutState.actions) => {
    shortcutState.actions = actions;
  },
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@/utils/window', () => ({
  tauriHandleClose: vi.fn(),
  tauriHandleToggleFullScreen: vi.fn(),
  tauriQuitApp: vi.fn(),
}));

vi.mock('@/utils/style', () => ({
  getStyles: vi.fn(),
}));

vi.mock('@/services/constants', () => ({
  MAX_ZOOM_LEVEL: 200,
  MIN_ZOOM_LEVEL: 50,
  ZOOM_STEP: 10,
  MAX_FONT_SIZE: 120,
  MIN_FONT_SIZE: 8,
  FONT_SIZE_STEP: 1,
  DEFAULT_BOOK_FONT: { defaultFontSize: 16 },
  MIN_TRANSLATION_OPACITY: 0.1,
  TRANSLATION_OPACITY_STEP: 0.1,
}));

vi.mock('@/app/reader/hooks/useBooksManager', () => ({
  default: () => ({
    getNextBookKey: () => 'book-1',
  }),
}));

const Harness = () => {
  useBookShortcuts({ sideBarBookKey: 'book-1', bookKeys: ['book-1'] });
  return null;
};

describe('useBookShortcuts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shortcutState.actions = null;
    currentViewSettings.readingRulerEnabled = true;
    currentViewSettings.scrolled = false;
    mockView.renderer.scrolled = false;
    currentViewSettings.writingMode = 'horizontal-tb';
    currentViewSettings.vertical = false;
    currentViewSettings.rtl = false;
    currentViewSettings.paragraphMode.enabled = false;
    currentViewState.inited = true;
    currentBookData.isFixedLayout = false;
    currentViewSettings.defaultFontSize = 16;
    currentViewSettings.zoomLevel = 100;
    otherBookData.isFixedLayout = false;
    otherViewSettings.defaultFontSize = 20;
    otherViewSettings.zoomLevel = 100;
    globalViewSettings.defaultFontSize = 16;
    mockView.book.dir = 'ltr';
    sideBarState.isSideBarPinned = false;
    sideBarState.isSideBarVisible = false;
    sideBarState.sideBarBookKey = 'book-1';
    currentSideBarTab = 'toc';
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    false,
    true,
  ])('keeps scroll-mode shortcut gestures in step for fixed layout=%s', (fixed) => {
    currentBookData.isFixedLayout = fixed;
    render(<Harness />);
    shortcutState.actions?.['onToggleScrollMode']?.();
    expect(currentViewSettings.scrolled).toBe(true);
    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('flow', 'scrolled');
    expect(mockApplyPageTurnAttributes).toHaveBeenCalledWith(mockView, currentViewSettings, fixed);
    mockApplyPageTurnAttributes.mockClear();
    shortcutState.actions?.['onToggleScrollMode']?.();
    expect(currentViewSettings.scrolled).toBe(false);
    expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('flow', 'paginated');
    expect(mockApplyPageTurnAttributes).toHaveBeenCalledWith(mockView, currentViewSettings, fixed);
  });

  it('routes page-turn shortcuts to reading ruler movement when enabled', () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatchSync').mockReturnValue(true);

    render(<Harness />);
    shortcutState.actions?.['onGoNext']?.();

    expect(dispatchSpy).toHaveBeenCalledWith('reading-ruler-move', {
      bookKey: 'book-1',
      direction: 'forward',
    });
    expect(mockView.next).not.toHaveBeenCalled();
  });

  it('uses reading order when directional shortcuts are handled in rtl books', () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatchSync').mockReturnValue(true);
    mockView.book.dir = 'rtl';

    render(<Harness />);
    shortcutState.actions?.['onGoRight']?.();

    expect(dispatchSpy).toHaveBeenCalledWith('reading-ruler-move', {
      bookKey: 'book-1',
      direction: 'backward',
    });
  });

  it('falls back to normal page navigation when the ruler is disabled', () => {
    vi.spyOn(eventDispatcher, 'dispatchSync').mockReturnValue(false);
    currentViewSettings.readingRulerEnabled = false;

    render(<Harness />);
    shortcutState.actions?.['onGoNext']?.();

    expect(mockView.next).toHaveBeenCalledWith(72, { discrete: true });
  });

  it('falls back to normal page navigation when the ruler cannot move further', () => {
    vi.spyOn(eventDispatcher, 'dispatchSync').mockReturnValue(false);

    render(<Harness />);
    shortcutState.actions?.['onGoNext']?.();

    expect(mockView.next).toHaveBeenCalledWith(72, { discrete: true });
  });

  it.each([
    ['onGoNext', true, false],
    ['onGoPrev', false, false],
    ['onGoRight', true, false],
    ['onGoLeft', false, false],
    ['onGoNext', true, true],
    ['onGoPrev', false, true],
  ])('leaves a turn that something else takes to it: %s (#9242)', (action, forward, scrolled) => {
    currentViewSettings.readingRulerEnabled = false;
    currentViewSettings.scrolled = scrolled;
    mockView.renderer.scrolled = scrolled;
    const dispatchSpy = vi
      .spyOn(eventDispatcher, 'dispatchSync')
      .mockImplementation((event) => event === 'reader-turn');

    render(<Harness />);
    shortcutState.actions?.[action]?.();

    // Asked twice, one key would bring up the next book and open it.
    const asked = dispatchSpy.mock.calls.filter(([event]) => event === 'reader-turn');
    expect(asked).toEqual([['reader-turn', { view: mockView, forward }]]);
    expect(mockView.next).not.toHaveBeenCalled();
    expect(mockView.prev).not.toHaveBeenCalled();
  });

  it('turns a whole screen in Scrolled Mode on Page Down and Page Up', () => {
    vi.spyOn(eventDispatcher, 'dispatchSync').mockReturnValue(false);
    currentViewSettings.readingRulerEnabled = false;
    currentViewSettings.scrolled = true;
    mockView.renderer.scrolled = true;

    render(<Harness />);
    shortcutState.actions?.['onGoNext']?.();
    shortcutState.actions?.['onGoPrev']?.();

    expect(mockView.next).toHaveBeenCalledWith(600, { discrete: true });
    expect(mockView.prev).toHaveBeenCalledWith(600, { discrete: true });
  });

  it('turns by one page where the renderer can, and a page elsewhere (#9705)', () => {
    vi.spyOn(eventDispatcher, 'dispatchSync').mockReturnValue(false);
    render(<Harness />);
    const press = () => {
      shortcutState.actions?.['onGoNextOnePage']?.();
      shortcutState.actions?.['onGoPrevOnePage']?.();
    };
    // A pedal key moved here from Next Page has to turn a reflowable book too.
    press();
    expect(mockView.next).toHaveBeenCalledWith(72, { discrete: true });
    expect(mockView.prev).toHaveBeenCalledWith(72, { discrete: true });

    const turnOnePage = vi.fn();
    Object.assign(mockView.renderer, { turnOnePage });
    try {
      press();
      expect(turnOnePage.mock.calls).toEqual([[true], [false]]);
      expect(mockView.next).toHaveBeenCalledTimes(1);

      mockView.renderer.scrolled = true;
      press();
      expect(turnOnePage).toHaveBeenCalledTimes(2);
      expect(mockView.next).toHaveBeenLastCalledWith(600, { discrete: true });
      expect(mockView.prev).toHaveBeenLastCalledWith(600, { discrete: true });
    } finally {
      Reflect.deleteProperty(mockView.renderer, 'turnOnePage');
    }
  });

  it('offers Shift+Left/Right to the one-page turn before the page turn (#9705)', () => {
    render(<Harness />);
    const order = Object.keys(shortcutState.actions!);
    expect(order.indexOf('onAdjustTextSelection')).toBeLessThan(order.indexOf('onGoNextOnePage'));
    expect(order.indexOf('onGoNextOnePage')).toBeLessThan(order.indexOf('onGoNext'));
    expect(order.indexOf('onGoPrevOnePage')).toBeLessThan(order.indexOf('onGoPrev'));
  });

  it('moves the reading ruler rather than the page on a one-page turn (#9705)', () => {
    const turnOnePage = vi.fn();
    Object.assign(mockView.renderer, { turnOnePage });
    const dispatchSpy = vi
      .spyOn(eventDispatcher, 'dispatchSync')
      .mockImplementation((name) => name === 'reading-ruler-move');
    try {
      render(<Harness />);
      shortcutState.actions?.['onGoNextOnePage']?.();
      expect(dispatchSpy).toHaveBeenCalledWith('reading-ruler-move', expect.anything());
      expect(turnOnePage).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(mockView.renderer, 'turnOnePage');
    }
  });

  it('jumps to the start of the book on Home, ignoring the reading ruler (#5660)', () => {
    vi.spyOn(eventDispatcher, 'dispatchSync').mockReturnValue(true);

    render(<Harness />);
    shortcutState.actions?.['onGoBookStart']?.();

    expect(mockView.goToFraction).toHaveBeenCalledWith(0);
  });

  it('jumps to the end of the book on End (#5660)', () => {
    render(<Harness />);
    shortcutState.actions?.['onGoBookEnd']?.();

    expect(mockView.goToFraction).toHaveBeenCalledWith(1);
  });

  it('ignores book start/end jumps until the view finished initializing (#5660)', () => {
    currentViewState.inited = false;

    render(<Harness />);
    shortcutState.actions?.['onGoBookStart']?.();
    shortcutState.actions?.['onGoBookEnd']?.();

    expect(mockView.goToFraction).not.toHaveBeenCalled();
  });

  it('dispatches rsvp-start for the current book when the RSVP shortcut fires', () => {
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    render(<Harness />);
    shortcutState.actions?.['onStartRSVP']?.();

    expect(dispatchSpy).toHaveBeenCalledWith('rsvp-start', { bookKey: 'book-1' });
  });

  it('targets the active book when the settings shortcut opens the dialog (#5591)', () => {
    render(<Harness />);
    shortcutState.actions?.['onOpenFontLayoutSettings']?.();

    expect(mockSetSettingsDialogBookKey).toHaveBeenCalledWith('book-1');
    expect(mockSetSettingsDialogOpen).toHaveBeenCalledWith(true);
  });

  it.each([
    {
      name: 'opens a hidden table of contents',
      state: { isSideBarVisible: false, sideBarBookKey: 'book-1', tab: 'toc' },
      expectedVisibility: true,
      writesTab: true,
    },
    {
      name: 'switches another sidebar tab to the table of contents',
      state: { isSideBarVisible: true, sideBarBookKey: 'book-1', tab: 'search' },
      expectedVisibility: true,
      writesTab: true,
    },
    {
      name: "switches another book's sidebar to the table of contents",
      state: { isSideBarVisible: true, sideBarBookKey: 'book-2', tab: 'toc' },
      expectedVisibility: true,
      writesTab: true,
    },
    {
      name: 'closes the current unpinned table of contents',
      state: { isSideBarVisible: true, sideBarBookKey: 'book-1', tab: 'toc' },
      expectedVisibility: false,
      writesTab: false,
    },
    {
      name: 'keeps the current pinned table of contents open',
      state: {
        isSideBarPinned: true,
        isSideBarVisible: true,
        sideBarBookKey: 'book-1',
        tab: 'toc',
      },
      expectedVisibility: undefined,
      writesTab: false,
    },
  ])('$name', ({ state, expectedVisibility, writesTab }) => {
    Object.assign(sideBarState, state);
    currentSideBarTab = state.tab;
    render(<Harness />);

    shortcutState.actions?.['onOpenTableOfContents']?.();

    if (expectedVisibility === undefined) {
      expect(mockSetSideBarVisible).not.toHaveBeenCalled();
      expect(mockSetSideBarBookKey).not.toHaveBeenCalled();
      expect(mockSetHoveredBookKey).not.toHaveBeenCalled();
    } else {
      expect(mockSetSideBarVisible).toHaveBeenCalledWith(expectedVisibility);
    }
    if (writesTab) {
      expect(mockSetConfig).toHaveBeenCalledWith('book-1', {
        viewSettings: { sideBarTab: 'toc' },
      });
    } else {
      expect(mockSetConfig).not.toHaveBeenCalled();
    }
  });

  describe('zoom gestures on the other book in Parallel Read (#8213)', () => {
    it('steps the font size of the reflowable book under the gesture', () => {
      currentBookData.isFixedLayout = true;
      render(<Harness />);
      eventDispatcher.dispatch('zoom-in', { bookKey: 'book-2', factor: 1 });

      expect(mockSaveViewSettings).toHaveBeenCalledExactlyOnceWith(
        { appPlatform: 'web' },
        'book-2',
        'defaultFontSize',
        21,
        true,
      );
      expect(mockSetViewSettings).not.toHaveBeenCalled();
    });

    it('scales the fixed-layout book under the gesture', () => {
      otherBookData.isFixedLayout = true;
      render(<Harness />);
      eventDispatcher.dispatch('zoom-out', { bookKey: 'book-2', factor: 1 });

      expect(mockSetViewSettings).toHaveBeenCalledExactlyOnceWith('book-2', otherViewSettings);
      expect(otherViewSettings.zoomLevel).toBe(90);
      expect(currentViewSettings.zoomLevel).toBe(100);
      expect(mockSaveViewSettings).not.toHaveBeenCalled();
    });
  });

  describe('zoom shortcuts on reflowable books (#5694)', () => {
    it('steps the font size up and keeps the change on the book', () => {
      render(<Harness />);
      shortcutState.actions?.['onZoomIn']?.();

      expect(mockSaveViewSettings).toHaveBeenCalledWith(
        { appPlatform: 'web' },
        'book-1',
        'defaultFontSize',
        17,
        true,
      );
      expect(mockView.renderer.setAttribute).not.toHaveBeenCalled();
    });

    it('steps the font size down', () => {
      render(<Harness />);
      shortcutState.actions?.['onZoomOut']?.();

      expect(mockSaveViewSettings).toHaveBeenCalledWith(
        { appPlatform: 'web' },
        'book-1',
        'defaultFontSize',
        15,
        true,
      );
    });

    it('scales the step with the pinch factor', () => {
      render(<Harness />);
      eventDispatcher.dispatch('zoom-in', { factor: 4 });

      expect(mockSaveViewSettings).toHaveBeenCalledWith(
        { appPlatform: 'web' },
        'book-1',
        'defaultFontSize',
        20,
        true,
      );
    });

    it('clamps the font size to the allowed range', () => {
      currentViewSettings.defaultFontSize = 8;
      render(<Harness />);
      shortcutState.actions?.['onZoomOut']?.();

      expect(mockSaveViewSettings).not.toHaveBeenCalled();
    });

    it('restores the global default font size on reset zoom', () => {
      currentViewSettings.defaultFontSize = 24;
      globalViewSettings.defaultFontSize = 18;
      render(<Harness />);
      shortcutState.actions?.['onResetZoom']?.();

      expect(mockSaveViewSettings).toHaveBeenCalledWith(
        { appPlatform: 'web' },
        'book-1',
        'defaultFontSize',
        18,
        true,
      );
    });

    it('keeps scaling fixed-layout books instead of resizing text', () => {
      currentBookData.isFixedLayout = true;
      render(<Harness />);
      shortcutState.actions?.['onZoomIn']?.();

      expect(mockView.renderer.setAttribute).toHaveBeenCalledWith('scale-factor', 110);
      expect(mockSaveViewSettings).not.toHaveBeenCalled();
    });
  });

  describe('mouse Back/Forward released outside the page (#6960)', () => {
    const release = (button: number) => {
      const event = new MouseEvent('mouseup', { button, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event;
    };

    afterEach(() => {
      localStorage.removeItem('customShortcuts');
    });

    it('goes back in the book instead of letting the webview leave the reader', () => {
      render(<Harness />);
      const event = release(3);

      expect(mockView.history.back).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
    });

    it('goes forward in the book on the Forward button', () => {
      render(<Harness />);
      const event = release(4);

      expect(mockView.history.forward).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
    });

    it('leaves a button bound to another action to that action', () => {
      localStorage.setItem('customShortcuts', JSON.stringify({ onToggleSideBar: ['MouseX1'] }));
      render(<Harness />);
      release(3);

      expect(mockView.history.back).not.toHaveBeenCalled();
    });

    it('lets the webview handle the button while no book is focused', () => {
      const NoBook = () => {
        useBookShortcuts({ sideBarBookKey: null, bookKeys: [] });
        return null;
      };
      render(<NoBook />);
      const event = release(3);

      expect(mockView.history.back).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it('ignores the other mouse buttons', () => {
      render(<Harness />);
      const event = release(0);

      expect(mockView.history.back).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });
  });
});

// Bilingual EPUBs carry their own translations (#8535): Shift+T shows or hides
// them, and Alt/Opt+Shift+Up/Down step the opacity of all translated text.
// A controller's Select (#7201).
describe('toggle-toolbar event', () => {
  beforeEach(() => {
    // Earlier tests leave dispatchSync stubbed.
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  it('toggles the toolbar, even with a button focused', () => {
    render(<Harness />);
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();

    expect(eventDispatcher.dispatchSync('toggle-toolbar')).toBe(true);
    expect(mockSetHoveredBookKey).toHaveBeenCalledWith('book-1');
  });

  it('does nothing under a dialog', () => {
    render(<Harness />);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);

    expect(eventDispatcher.dispatchSync('toggle-toolbar')).toBe(false);
    expect(mockSetHoveredBookKey).not.toHaveBeenCalled();
  });
});

// A controller's X, Y and Start (#7201) open the reader's panels and Settings.
describe('controller buttons under a menu', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  const press = (id: string) => eventDispatcher.dispatchSync('gamepad-input', { id });

  it.each([
    ['X', 'Button2'],
    ['Y', 'Button3'],
    ['Start', 'Button9'],
  ])('%s does nothing behind an open menu', (_name, id) => {
    render(<Harness />);
    expect(press(id)).toBe(false);

    const menu = document.createElement('button');
    menu.setAttribute('aria-haspopup', 'menu');
    menu.setAttribute('aria-expanded', 'true');
    document.body.append(menu);
    expect(press(id)).toBe(true);
  });

  it.each([
    ['A', 'Button0'],
    ['B', 'Button1'],
    ['D-pad down', 'Button13'],
  ])('%s still reaches an open menu', (_name, id) => {
    render(<Harness />);
    const menu = document.createElement('button');
    menu.setAttribute('aria-haspopup', 'menu');
    menu.setAttribute('aria-expanded', 'true');
    document.body.append(menu);
    expect(press(id)).toBe(false);
  });
});

describe('translated text shortcuts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentViewSettings.translationOpacity = 1;
    currentViewSettings.hideEmbeddedTranslation = false;
  });

  afterEach(cleanup);

  // The shortcuts save one at a time, after the saves queued before them.
  const savesDone = () => new Promise((resolve) => setTimeout(resolve));

  it('toggles the embedded translation', async () => {
    render(<Harness />);
    expect(shortcutState.actions?.['onToggleEmbeddedTranslation']?.()).toBe(true);
    await savesDone();
    expect(mockSaveViewSettings).toHaveBeenCalledWith(
      { appPlatform: 'web' },
      'book-1',
      'hideEmbeddedTranslation',
      true,
    );

    currentViewSettings.hideEmbeddedTranslation = true;
    shortcutState.actions?.['onToggleEmbeddedTranslation']?.();
    await savesDone();
    expect(mockSaveViewSettings).toHaveBeenLastCalledWith(
      { appPlatform: 'web' },
      'book-1',
      'hideEmbeddedTranslation',
      false,
    );
  });

  it('steps the opacity down and up by 10%', async () => {
    currentViewSettings.translationOpacity = 0.3;
    render(<Harness />);
    shortcutState.actions?.['onDecreaseTranslationOpacity']?.();
    await savesDone();
    expect(mockSaveViewSettings).toHaveBeenLastCalledWith(
      { appPlatform: 'web' },
      'book-1',
      'translationOpacity',
      0.2,
    );
    shortcutState.actions?.['onIncreaseTranslationOpacity']?.();
    await savesDone();
    expect(mockSaveViewSettings).toHaveBeenLastCalledWith(
      { appPlatform: 'web' },
      'book-1',
      'translationOpacity',
      0.4,
    );
  });

  // In parallel read a global save writes the other book's settings first and
  // updates this book only after that write: a held key presses again meanwhile.
  it('steps from the value the last press saved, while that save is running', async () => {
    currentViewSettings.translationOpacity = 0.3;
    let finishSave = () => {};
    const slowSave = (_env: unknown, _bookKey: string, key: string, value: number) =>
      new Promise<void>((resolve) => {
        finishSave = () => {
          Object.assign(currentViewSettings, { [key]: value });
          resolve();
        };
      });
    mockSaveViewSettings.mockImplementationOnce(slowSave).mockImplementationOnce(slowSave);
    render(<Harness />);
    shortcutState.actions?.['onDecreaseTranslationOpacity']?.();
    shortcutState.actions?.['onDecreaseTranslationOpacity']?.();
    await waitFor(() => expect(mockSaveViewSettings).toHaveBeenCalled());
    finishSave();
    await waitFor(() => expect(mockSaveViewSettings).toHaveBeenCalledTimes(2));
    finishSave();
    expect(mockSaveViewSettings.mock.calls.map((call) => call[3])).toEqual([0.2, 0.1]);
  });

  it('keeps the opacity between 10% and 100%', async () => {
    render(<Harness />);
    shortcutState.actions?.['onIncreaseTranslationOpacity']?.();
    await savesDone();
    currentViewSettings.translationOpacity = 0.1;
    shortcutState.actions?.['onDecreaseTranslationOpacity']?.();
    await savesDone();
    expect(mockSaveViewSettings).not.toHaveBeenCalled();
  });
});

describe('useBookShortcuts subscriptions', () => {
  afterEach(cleanup);

  it('goes back from a comic panel to its page on Escape, unless a menu is open', () => {
    Object.assign(mockView.renderer, { getContents: () => [{ index: 0, doc: document }] });
    render(<Harness />);
    const menu = document.createElement('button');
    menu.setAttribute('aria-haspopup', 'menu');
    menu.setAttribute('aria-expanded', 'true');
    document.body.append(menu);
    expect(shortcutState.actions?.['onEscape']?.()).toBe(false);
    expect(mockClosePanel).not.toHaveBeenCalled();
    menu.remove();
    expect(shortcutState.actions?.['onEscape']?.()).toBe(true);
    expect(mockClosePanel).toHaveBeenCalledWith(document);
  });

  // The reader calls this hook; every page turn writes the book's progress into the book data
  it('a book-data change does not re-render the component using it', () => {
    const onRender = vi.fn();
    render(
      <Profiler id='shortcuts' onRender={onRender}>
        <Harness />
      </Profiler>,
    );
    onRender.mockClear();
    act(() => useBookDataStore.setState({ booksData: {} }));
    expect(onRender).not.toHaveBeenCalled();
  });

  // ...and an opening book updates its view state many times
  it('a view state change does not re-render the component using it', () => {
    const onRender = vi.fn();
    render(
      <Profiler id='shortcuts' onRender={onRender}>
        <Harness />
      </Profiler>,
    );
    onRender.mockClear();
    // The mocked store keeps only what the hook reads; this view state is just something new.
    const viewStates = { 'book-1': { loading: false } } as unknown as ReturnType<
      typeof useReaderStore.getState
    >['viewStates'];
    act(() => useReaderStore.setState({ viewStates }));
    expect(onRender).not.toHaveBeenCalled();
  });
});
