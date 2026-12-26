// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';

import HeaderBar from '@/app/reader/components/HeaderBar';
import { useTrafficLight } from '@/hooks/useTrafficLight';
import { useTrafficLightStore } from '@/store/trafficLightStore';

// A store hook called with a selector, or without one for the whole state.
const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

// jsdom ships no ResizeObserver, and both HeaderBar and useTrafficLight
// construct one. `observe()` is a no-op here: the traffic-light hook falls
// back to the store's standard h-11 height when the observer never fires,
// which is all this test needs.
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// The store reaches the window API through `await import('@tauri-apps/api/window')`,
// so stub the IPC bridge it talks to rather than the module: the app is windowed,
// never fullscreen, and its fullscreen listeners never fire.
(globalThis as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  invoke: async (cmd: string) => (cmd === 'plugin:window|is_fullscreen' ? false : 0),
  transformCallback: () => 0,
  convertFileSrc: (src: string) => src,
};
(globalThis as unknown as Record<string, unknown>)['__TAURI_EVENT_PLUGIN_INTERNALS__'] = {
  unregisterListener: () => {},
};

const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

const appService = { isMobile: false, hasTrafficLight: true, hasWindowBar: false };
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: storeHook(() => ({
    settings: { globalReadSettings: { highlightStyle: 'highlight', highlightStyles: {} } },
  })),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ isDarkMode: false, systemUIVisible: true, statusBarHeight: 0 }),
}));
// The reader is showing a single book with the sidebar closed — the state in
// which HeaderBar owns the traffic lights and hides them when unhovered.
let isSideBarVisible = false;
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: storeHook(() => ({
    isSideBarVisible,
    getIsSideBarVisible: () => isSideBarVisible,
  })),
}));

// `null` is what WindowButtons' close handler writes before it closes the last
// book and routes back to the library.
let hoveredBookKey: string | null = null;
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    bookKeys: ['book-1'],
    hoveredBookKey,
    getView: () => null,
    getViewSettings: () => ({ enableAnnotationQuickActions: false, showInstantDrawButton: true }),
    setHoveredBookKey: vi.fn(),
  })),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: () => null, getConfig: () => null })),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/utils/insets', () => ({
  getHeaderTriggerHeight: () => 0,
  getHorizontalInsetStyle: () => ({}),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));
vi.mock('@/app/reader/components/SidebarToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/BookmarkToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/NotebookToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/TranslationToggler', () => ({ default: () => null }));
vi.mock('@/app/reader/components/ViewMenu', () => ({ default: () => null }));
vi.mock('@/app/reader/components/SyncInfoDialog', () => ({ default: () => null }));
vi.mock('@/components/WindowButtons', () => ({ default: () => null }));
vi.mock('@/components/Dropdown', () => ({ default: () => null }));
vi.mock('@/components/ModalPortal', () => ({ default: () => null }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

const renderReaderHeader = () =>
  render(
    <HeaderBar
      bookKey='book-1'
      bookTitle='Book'
      isTopLeft={true}
      isHoveredAnim={false}
      gridInsets={insets}
      screenInsets={insets}
      onCloseBook={vi.fn()}
      onGoToLibrary={vi.fn()}
    />,
  );

// Stands in for LibraryHeader, which drives the traffic lights through the
// same hook. Rendering the real header would pull in the whole library page's
// menu tree without changing what is under test.
const LibraryHeaderStandIn = () => {
  const headerRef = useRef<HTMLDivElement>(null);
  useTrafficLight(headerRef);
  return <div ref={headerRef} />;
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  hoveredBookKey = null;
  isSideBarVisible = false;
  mockInvoke.mockClear();
  useTrafficLightStore.setState({
    isTrafficLightVisible: false,
    shouldShowTrafficLight: false,
    trafficLightInFullscreen: false,
    headerHeight: 44,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem('i18nextLng');
});

describe('traffic lights when the reader hands the window back to the library', () => {
  it('keeps them shown on the library page in a windowed (non-fullscreen) app', async () => {
    // Reader, sidebar closed, header unhovered: the header schedules its
    // deferred hide.
    renderReaderHeader().unmount();

    // Navigation lands on the library, which always wants them shown.
    render(<LibraryHeaderStandIn />);

    // The reader's deferred hide comes due after the library is up.
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(useTrafficLightStore.getState().isTrafficLightVisible).toBe(true);
    expect(mockInvoke).toHaveBeenLastCalledWith('set_traffic_lights', {
      visible: true,
      headerHeight: 44,
    });
  });
});

// An RTL UI puts the sidebar on the right and the notebook on the left, so the
// open sidebar no longer sits under the traffic lights: the unhovered header
// hides them as it does with no panel open.
describe('traffic lights in an RTL UI', () => {
  it('hides them when the header is left with the sidebar open on the right', async () => {
    localStorage.setItem('i18nextLng', 'ar');
    isSideBarVisible = true;
    renderReaderHeader();

    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(useTrafficLightStore.getState().isTrafficLightVisible).toBe(false);
  });
});
