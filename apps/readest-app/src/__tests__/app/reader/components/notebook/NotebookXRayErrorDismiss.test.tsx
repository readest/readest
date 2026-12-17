// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sideBarBookKey: 'book1-1' as string | null,
  bookDoc: { metadata: { language: 'en' } } as { metadata: { language: string } } | null,
  settings: {
    globalReadSettings: {
      notebookWidth: '30%',
      isNotebookPinned: false,
      notebookActiveTab: 'notes' as 'notes' | 'ai' | 'dictionary' | 'xray',
    },
    globalViewSettings: { isEink: false },
  },
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: h.settings }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({ bookDoc: h.bookDoc }),
    getConfig: () => ({ booknotes: [] }),
    setConfig: vi.fn(),
    updateBooknotes: vi.fn(),
    saveConfig: vi.fn(),
  })),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => ({ rtl: false, isEink: false }) }),
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    sideBarBookKey: h.sideBarBookKey,
    setSideBarVisible: vi.fn(),
    setSearchBarVisible: vi.fn(),
    clearBooknotesNav: vi.fn(),
  }),
}));

vi.mock('@/store/aiChatStore', () => ({
  useAIChatStore: () => ({ activeConversationId: null }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    updateAppTheme: vi.fn(),
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    systemUIVisible: false,
    statusBarHeight: 0,
    isIPhoneDuo: false,
  }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: false } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));

vi.mock('@/hooks/useSwipeToDismiss', () => ({
  useSwipeToDismiss: () => ({
    panelRef: { current: null },
    overlayRef: { current: null },
    panelHeight: { current: 0 },
    handleVerticalDragStart: vi.fn(),
  }),
}));

vi.mock('@/hooks/usePanelResize', () => ({
  usePanelResize: () => ({ handleResizeStart: vi.fn(), handleResizeKeyDown: vi.fn() }),
}));

vi.mock('@/hooks/useShortcuts', () => ({ default: vi.fn() }));
vi.mock('@/helpers/settings', () => ({ saveSysSettings: vi.fn() }));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { on: vi.fn(), off: vi.fn() },
}));
vi.mock('@/app/reader/hooks/useNotebookDocumentCoordinator', () => ({
  flushNotebookDocument: vi.fn(),
  useNotebookDocumentCoordinator: vi.fn(),
}));
vi.mock('@/components/Overlay', () => ({ Overlay: () => null }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/app/reader/components/notebook/NotebookEditor', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/DictionaryView', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/AIAssistant', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/NotebookTabNavigation', () => ({
  default: () => null,
}));
vi.mock('next/dynamic', () => ({
  default: () => () => null,
}));

import Notebook from '@/app/reader/components/notebook/Notebook';
import { useXRayStore } from '@/services/xray/xrayService';
import { useNotebookStore } from '@/store/notebookStore';

describe('Notebook X-Ray error auto-dismiss', () => {
  beforeEach(() => {
    h.sideBarBookKey = 'book1-1';
    h.bookDoc = { metadata: { language: 'en' } };
    h.settings.globalReadSettings.isNotebookPinned = false;
    h.settings.globalReadSettings.notebookActiveTab = 'notes';
    useNotebookStore.setState({
      notebookWidth: '30%',
      isNotebookVisible: false,
      isNotebookPinned: false,
      notebookActiveTab: 'notes',
    });
    useXRayStore.setState({ updates: {}, revision: 0, lookup: null, isDocked: false });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test('closing the Notebook while on the X-Ray tab dismisses the X-Ray error', () => {
    useXRayStore.setState({ updates: { book1: { running: false, error: 'Request failed' } } });
    render(<Notebook />);

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('xray');
      useNotebookStore.getState().setNotebookVisible(true);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Request failed');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });

  test('unpinning a pinned Notebook while on the X-Ray tab dismisses the X-Ray error', () => {
    h.settings.globalReadSettings.isNotebookPinned = true;
    h.settings.globalReadSettings.notebookActiveTab = 'xray';
    useXRayStore.setState({ updates: { book1: { running: false, error: 'Request failed' } } });
    render(<Notebook />);

    expect(useNotebookStore.getState().isNotebookVisible).toBe(true);
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Request failed');

    fireEvent.click(screen.getByRole('button', { name: 'Unpin Notebook' }));
    expect(useNotebookStore.getState().isNotebookVisible).toBe(false);
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });

  test('leaving the reader while on the X-Ray tab dismisses the X-Ray error', () => {
    useXRayStore.setState({ updates: { book1: { running: false, error: 'Request failed' } } });
    const { unmount } = render(<Notebook />);

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('xray');
      useNotebookStore.getState().setNotebookVisible(true);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Request failed');

    unmount();
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });

  test('switching from the X-Ray tab to another tab dismisses the X-Ray error', () => {
    useXRayStore.setState({ updates: { book1: { running: false, error: 'Request failed' } } });
    render(<Notebook />);

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('xray');
      useNotebookStore.getState().setNotebookVisible(true);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Request failed');

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('notes');
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });

  test('shows error once on the X-Ray tab even if other tabs are opened and closed first', () => {
    useXRayStore.setState({ updates: { book1: { running: false, error: 'Background error' } } });
    render(<Notebook />);

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('notes');
      useNotebookStore.getState().setNotebookVisible(true);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Background error');

    act(() => {
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Background error');

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('dictionary');
      useNotebookStore.getState().setNotebookVisible(true);
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Background error');

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('xray');
      useNotebookStore.getState().setNotebookVisible(true);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Background error');

    act(() => {
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });

  test('closing while an update is running preserves running state and shows later errors once', () => {
    useXRayStore.setState({ updates: { book1: { running: true } } });
    render(<Notebook />);

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('xray');
      useNotebookStore.getState().setNotebookVisible(true);
    });
    act(() => {
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.running).toBe(true);

    act(() => {
      useXRayStore.setState({ updates: { book1: { running: false, error: 'Timed out' } } });
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Timed out');

    act(() => {
      useNotebookStore.getState().setNotebookVisible(true);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Timed out');

    act(() => {
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });

  test('does not dismiss error on StrictMode initial mount when X-Ray tab is open', () => {
    h.settings.globalReadSettings.isNotebookPinned = true;
    h.settings.globalReadSettings.notebookActiveTab = 'xray';
    useXRayStore.setState({ updates: { book1: { running: false, error: 'Mount error' } } });

    render(
      <StrictMode>
        <Notebook />
      </StrictMode>,
    );
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Mount error');

    act(() => {
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });

  test('switching books dismisses the viewed error on the previous book only', () => {
    useXRayStore.setState({
      updates: {
        book1: { running: false, error: 'Book 1 error' },
        book2: { running: false, error: 'Book 2 error' },
      },
    });
    const { rerender } = render(<Notebook />);

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('xray');
      useNotebookStore.getState().setNotebookVisible(true);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Book 1 error');
    expect(useXRayStore.getState().updates['book2']?.error).toBe('Book 2 error');

    h.sideBarBookKey = 'book2-1';
    rerender(<Notebook />);

    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
    expect(useXRayStore.getState().updates['book2']?.error).toBe('Book 2 error');
  });

  test('reopening a book on a pinned X-Ray tab keeps an error it has not shown yet', () => {
    // The sidebar still holds the key the book had before it was closed, and
    // its data stays loaded under the book hash; the reopened book gets a new key.
    h.sideBarBookKey = 'book1-old';
    h.settings.globalReadSettings.isNotebookPinned = true;
    h.settings.globalReadSettings.notebookActiveTab = 'xray';
    useNotebookStore.setState({
      isNotebookVisible: true,
      isNotebookPinned: true,
      notebookActiveTab: 'xray',
    });
    useXRayStore.setState({ updates: { book1: { running: false, error: 'Failed while away' } } });
    const { rerender } = render(<Notebook />);

    h.sideBarBookKey = 'book1-new';
    rerender(<Notebook />);
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Failed while away');

    act(() => {
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });

  test('does not dismiss an error if Notebook closes before bookDoc is loaded', () => {
    h.bookDoc = null;
    useXRayStore.setState({ updates: { book1: { running: false, error: 'Early error' } } });
    const { rerender } = render(<Notebook />);

    act(() => {
      useNotebookStore.getState().setNotebookActiveTab('xray');
      useNotebookStore.getState().setNotebookVisible(true);
    });
    act(() => {
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Early error');

    h.bookDoc = { metadata: { language: 'en' } };
    rerender(<Notebook />);
    act(() => {
      useNotebookStore.getState().setNotebookVisible(true);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBe('Early error');

    act(() => {
      useNotebookStore.getState().setNotebookVisible(false);
    });
    expect(useXRayStore.getState().updates['book1']?.error).toBeUndefined();
  });
});
