// @vitest-environment happy-dom
import { StrictMode, useEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Back in the reader: Android's Back key, and a controller's B on every
// platform (#7201). Each press closes one layer; with nothing left it leaves
// the book.
const h = vi.hoisted(() => ({
  isAndroidApp: false,
  hoveredBookKey: '',
  isSideBarVisible: false,
  drawingEnabled: false,
  setHoveredBookKey: vi.fn(),
  setSideBarVisible: vi.fn(),
  setDrawingEnabled: vi.fn(),
  settingsDialog: null as (() => () => void) | null,
  // A store read by a selector, whole, or through getState.
  store: <T,>(state: () => T) =>
    Object.assign((select?: (s: T) => unknown) => (select ? select(state()) : state()), {
      getState: state,
    }),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ back: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: {
      isMobileApp: h.isAndroidApp,
      isIOSApp: false,
      isAndroidApp: h.isAndroidApp,
      appPlatform: h.isAndroidApp ? 'tauri' : 'web',
      hasSafeAreaInset: false,
      hasRoundedWindow: false,
    },
  }),
}));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ onUpdateInsets: vi.fn() }) }));
vi.mock('@/hooks/useLibrary', () => ({ useLibrary: () => ({ libraryLoaded: true }) }));
vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock: vi.fn() }));
vi.mock('@/app/reader/hooks/useScreenBrightness', () => ({ useScreenBrightness: vi.fn() }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferManager: vi.fn() }));
vi.mock('@/hooks/useReplicaPull', () => ({ useReplicaPull: vi.fn() }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.store(() => ({
    settings: { alwaysShowStatusBar: false, globalReadSettings: {} },
  })),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.store(() => ({
    hoveredBookKey: h.hoveredBookKey,
    setHoveredBookKey: h.setHoveredBookKey,
    viewStates: { 'book-1': { drawingEnabled: h.drawingEnabled }, 'book-2': {} },
    setDrawingEnabled: h.setDrawingEnabled,
  })),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: h.store(() => ({
    isSideBarVisible: h.isSideBarVisible,
    setSideBarVisible: h.setSideBarVisible,
  })),
}));
vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: h.store(() => ({ isNotebookVisible: false, setNotebookVisible: vi.fn() })),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: h.store(() => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  })),
}));
vi.mock('@/styles/fonts', () => ({ mountAdditionalFonts: vi.fn() }));
vi.mock('@/utils/open', () => ({ interceptWindowOpen: vi.fn() }));
vi.mock('@/utils/time', () => ({ initDayjs: vi.fn() }));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));
vi.mock('@/utils/bridge', () => ({
  getSysFontsList: vi.fn(),
  setSystemUIVisibility: vi.fn(() => Promise.resolve({ success: true })),
}));
vi.mock('@/components/AboutWindow', () => ({ AboutWindow: () => null }));
vi.mock('@/components/stats/ReadingStatsDialog', () => ({ default: () => null }));
vi.mock('@/components/vocabulary/VocabularyDialog', () => ({ VocabularyDialog: () => null }));
vi.mock('@/components/KeyboardShortcutsHelp', () => ({ KeyboardShortcutsHelp: () => null }));
vi.mock('@/components/UpdaterWindow', () => ({ UpdaterWindow: () => null }));
vi.mock('@/components/Toast', () => ({ Toast: () => null }));
vi.mock('@/app/reader/components/ProofreadRules', () => ({ ProofreadRulesManager: () => null }));
vi.mock('@/app/reader/components/ReaderContent', () => ({
  default: () => {
    useEffect(() => h.settingsDialog?.(), []);
    return null;
  },
}));

import Reader from '@/app/reader/components/Reader';
import { eventDispatcher } from '@/utils/event';

const back = () => {
  let taken = false;
  act(() => {
    taken = eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
  });
  return taken;
};

const closeReader = vi.fn();
const goToLibrary = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  h.isAndroidApp = false;
  h.hoveredBookKey = '';
  h.isSideBarVisible = false;
  h.drawingEnabled = false;
  h.settingsDialog = null;
  eventDispatcher.on('close-reader', closeReader);
  eventDispatcher.on('go-to-library', goToLibrary);
});

afterEach(() => {
  cleanup();
  eventDispatcher.off('close-reader', closeReader);
  eventDispatcher.off('go-to-library', goToLibrary);
});

describe('Reader Back', () => {
  it('hides the toolbar first, outside Android too', () => {
    h.hoveredBookKey = 'book-1';
    render(<Reader />);

    expect(back()).toBe(true);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith('');
    expect(goToLibrary).not.toHaveBeenCalled();
  });

  it.each([true, false])('ends drawing before it leaves the book (Android: %s)', (isAndroidApp) => {
    h.isAndroidApp = isAndroidApp;
    h.drawingEnabled = true;
    render(<Reader />);

    expect(back()).toBe(true);
    expect(closeReader).not.toHaveBeenCalled();
    expect(goToLibrary).not.toHaveBeenCalled();
    expect(h.setDrawingEnabled.mock.calls).toEqual([['book-1', false]]);
  });

  it('closes a sidebar over the drawing first', () => {
    h.drawingEnabled = true;
    h.isSideBarVisible = true;
    render(<Reader />);

    expect(back()).toBe(true);
    expect(h.setSideBarVisible).toHaveBeenCalledWith(false);
    expect(h.setDrawingEnabled).not.toHaveBeenCalled();
  });

  it('goes to the library the way the toolbar does, outside Android', () => {
    render(<Reader />);

    expect(back()).toBe(true);
    expect(goToLibrary).toHaveBeenCalledOnce();
    expect(closeReader).not.toHaveBeenCalled();
  });

  // The newest listener runs first, so the reader must keep its place: opening
  // the sidebar under an open menu must not put the reader ahead of the menu.
  it('leaves Back to a menu opened before the sidebar changed', () => {
    const { rerender } = render(<Reader />);
    const closeMenu = vi.fn(() => true);
    eventDispatcher.onSync('native-key-down', closeMenu);
    h.isSideBarVisible = true;
    rerender(<Reader />);
    h.isSideBarVisible = false;
    rerender(<Reader />);

    expect(back()).toBe(true);
    eventDispatcher.offSync('native-key-down', closeMenu);
    expect(closeMenu).toHaveBeenCalledOnce();
    expect(goToLibrary).not.toHaveBeenCalled();
  });

  // Settings stays open across leaving the reader and coming back, and then
  // mounts together with it.
  it.each([
    ['', undefined],
    [' under StrictMode', StrictMode],
  ])('leaves Back to a dialog mounted with the reader%s', (_name, wrapper) => {
    const closeDialog = vi.fn(() => true);
    h.settingsDialog = () => {
      eventDispatcher.onSync('native-key-down', closeDialog);
      return () => eventDispatcher.offSync('native-key-down', closeDialog);
    };
    render(<Reader />, { wrapper });

    expect(back()).toBe(true);
    expect(closeDialog).toHaveBeenCalledOnce();
    expect(goToLibrary).not.toHaveBeenCalled();
  });

  it('keeps closing the reader through history on Android', () => {
    h.isAndroidApp = true;
    render(<Reader />);

    expect(back()).toBe(true);
    expect(closeReader).toHaveBeenCalledOnce();
    expect(goToLibrary).not.toHaveBeenCalled();
  });
});
