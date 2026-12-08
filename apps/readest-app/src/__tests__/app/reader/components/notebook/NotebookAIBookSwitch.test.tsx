// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';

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
  useAIChatStore: () => ({
    activeConversationId: null,
    activeConversationBookHash: null,
    currentBookHash: null,
  }),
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
// Stands in for the AI tab's own state, such as an indexing run in progress.
vi.mock('@/app/reader/components/notebook/AIAssistant', () => ({
  default: () => {
    const [indexing, setIndexing] = useState(false);
    if (indexing) return <p>Indexing book...</p>;
    return <button onClick={() => setIndexing(true)}>Start Indexing</button>;
  },
}));
vi.mock('@/app/reader/components/notebook/NotebookTabNavigation', () => ({
  default: () => null,
}));
vi.mock('next/dynamic', () => ({
  default: () => () => null,
}));

import Notebook from '@/app/reader/components/notebook/Notebook';
import { useNotebookStore } from '@/store/notebookStore';

// Parallel read, or a widget opening another book in place, moves the AI tab
// to another book while the reader stays mounted.
test('keeps an indexing run on screen when the AI tab switches books and back', () => {
  const { rerender } = render(<Notebook />);
  act(() => {
    useNotebookStore.getState().setNotebookActiveTab('ai');
    useNotebookStore.getState().setNotebookVisible(true);
  });
  fireEvent.click(screen.getByText('Start Indexing'));

  h.sideBarBookKey = 'book2-1';
  rerender(<Notebook />);
  h.sideBarBookKey = 'book1-1';
  rerender(<Notebook />);

  expect(screen.queryByText('Start Indexing')).toBeNull();
  expect(screen.getByText('Indexing book...').tagName).toBe('P');
});
