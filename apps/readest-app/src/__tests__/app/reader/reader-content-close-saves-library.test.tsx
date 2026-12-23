// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Profiler } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';

import type { Book, BookConfig, BookNote } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const h = vi.hoisted(() => {
  const appService = {
    hasWindow: true,
    isDesktopApp: false,
    saveSettings: vi.fn(async (_settings: unknown) => {}),
    saveBookConfig: vi.fn(async (_book: unknown, _config: unknown, _settings: unknown) => {}),
    saveLibraryBooks: vi.fn(async (_books: unknown[]) => {}),
    ask: vi.fn(async (_message: string) => false),
  };
  return {
    appService,
    envConfig: { getAppService: async () => appService },
    onCloseWindow: vi.fn(async (_callback: () => unknown) => () => {}),
    navigate: vi.fn(),
    notebookSaved: vi.fn(() => true),
    bookKeys: ['h1-k1'],
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: h.navigate, push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => null,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: h.envConfig, appService: h.appService }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useAndroidGamepadConnection', () => ({
  useAndroidGamepadConnection: () => false,
}));
vi.mock('@/hooks/useGamepad', () => ({ useGamepad: () => {} }));
vi.mock('@/app/reader/hooks/useBooksManager', () => ({
  default: () => ({ bookKeys: h.bookKeys, dismissBook: vi.fn(), getNextBookKey: vi.fn() }),
}));
vi.mock('@/app/reader/hooks/useBookShortcuts', () => ({ default: () => {} }));
vi.mock('@/app/reader/hooks/useNotebookDocumentCoordinator', () => ({
  flushNotebookDocument: async () => ({ ok: true }),
  discardNotebookDocument: vi.fn(),
}));
vi.mock('@/app/reader/services/notebookDocumentCoordinator', () => ({
  canTransitionWithNotebookRecovery: h.notebookSaved,
}));
vi.mock('@/utils/window', () => ({
  tauriHandleClose: vi.fn(),
  tauriHandleOnCloseWindow: h.onCloseWindow,
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'main', close: vi.fn() }),
}));
vi.mock('@/utils/discord', () => ({ clearDiscordPresence: vi.fn() }));
vi.mock('@/app/reader/components/sidebar/SideBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/Notebook', () => ({ default: () => null }));
vi.mock('@/app/reader/components/notebook/NotebookTransitionAlert', () => ({
  default: () => null,
}));
vi.mock('@/app/reader/components/BooksGrid', () => ({ default: () => null }));
vi.mock('@/app/reader/components/audiobook/AudiobookPairingDialog', () => ({
  default: () => null,
}));
vi.mock('@/app/reader/components/hardcover/HardcoverLinkDialog', () => ({ default: () => null }));
vi.mock('@/app/reader/components/pagebound/PageboundLinkDialog', () => ({ default: () => null }));
vi.mock('@/components/localsend/LocalSendManager', () => ({ default: () => null }));
vi.mock('@/components/settings/SettingsDialog', () => ({ default: () => null }));
vi.mock('@/components/metadata', () => ({ BookDetailModal: () => null }));
vi.mock('@/app/library/components/ShareBookDialog', () => ({ default: () => null }));

import ReaderContent from '@/app/reader/components/ReaderContent';
import { flushPendingLibrarySave, useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

const book = {
  hash: 'h1',
  format: 'EPUB',
  title: 'Book',
  author: 'Author',
  progress: [27, 39],
  createdAt: 1,
  updatedAt: 1,
} as Book;

describe('ReaderContent window close', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLibraryStore.getState().setLibrary([book]);
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book,
          file: null,
          config: { progress: [29, 39], location: 'cfi-29', updatedAt: 1 } as BookConfig,
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });
    useReaderStore.setState({
      viewStates: {
        'h1-k1': { key: 'h1-k1', isPrimary: true } as NonNullable<
          ReturnType<ReturnType<typeof useReaderStore.getState>['getViewState']>
        >,
      },
    });
  });

  afterEach(async () => {
    cleanup();
    await flushPendingLibrarySave();
  });

  // Closing the reader window quits the app on Windows/Linux: the close
  // handler must not resolve until the library row carries the final
  // progress, or the shelf shows the old percentage on next launch (#6623).
  test('saves the library progress before the window is allowed to close', async () => {
    render(<ReaderContent settings={{} as SystemSettings} />);
    await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());

    const onClose = h.onCloseWindow.mock.calls.at(-1)![0];
    await onClose();

    expect(h.appService.saveLibraryBooks).toHaveBeenCalled();
    const saved = h.appService.saveLibraryBooks.mock.calls.at(-1)![0] as Book[];
    expect(saved.find((b) => b.hash === 'h1')?.progress).toEqual([29, 39]);
  });

  // The window waits for this close: one that threw left it open for good.
  // With a full disk all its saves fail, and one No is an answer for them all.
  test.each([
    ['closes when a failed save is given up', [false], 1, 1],
    ['saves again when asked to', [true, true], 2, 2],
  ])('%s', async (_name, answers, configSaves, settingsSaves) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<ReaderContent settings={{} as SystemSettings} />);
    await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());
    // Opening the book may have saved the settings already.
    await act(async () => {});
    h.appService.saveSettings.mockClear();

    h.appService.saveBookConfig.mockRejectedValueOnce(new Error('disk full'));
    h.appService.saveSettings.mockRejectedValueOnce(new Error('disk full'));
    for (const answer of answers) h.appService.ask.mockResolvedValueOnce(answer);
    const close = h.onCloseWindow.mock.calls.at(-1)![0];
    await expect(close()).resolves.toBeUndefined();

    expect(h.appService.ask).toHaveBeenCalledTimes(answers.length);
    expect(h.appService.saveBookConfig).toHaveBeenCalledTimes(configSaves);
    expect(h.appService.saveSettings).toHaveBeenCalledTimes(settingsSaves);
  });

  test('asks once for two books that fail to save together', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { booksData } = useBookDataStore.getState();
    const second = { ...book, hash: 'h2' };
    useLibraryStore.getState().setLibrary([book, second]);
    useBookDataStore.setState({
      booksData: { ...booksData, h2: { ...booksData['h1']!, id: 'h2', book: second } },
    });
    const { viewStates } = useReaderStore.getState();
    useReaderStore.setState({
      viewStates: { ...viewStates, 'h2-k2': { ...viewStates['h1-k1']!, key: 'h2-k2' } },
    });
    h.bookKeys = ['h1-k1', 'h2-k2'];
    try {
      render(<ReaderContent settings={{} as SystemSettings} />);
      await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());
      h.appService.saveBookConfig.mockRejectedValueOnce(new Error('disk full'));
      h.appService.saveBookConfig.mockRejectedValueOnce(new Error('disk full'));
      h.appService.ask.mockResolvedValueOnce(true);
      await h.onCloseWindow.mock.calls.at(-1)![0]();

      expect(h.appService.ask).toHaveBeenCalledOnce();
      const saved = h.appService.saveBookConfig.mock.calls.map(([saved]) => (saved as Book).hash);
      expect(saved.sort()).toEqual(['h1', 'h1', 'h2', 'h2']);
    } finally {
      h.bookKeys = ['h1-k1'];
    }
  });

  // The question can wait behind another window while its settings change there.
  test('saves with the settings as they are once the question is answered', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<ReaderContent settings={{} as SystemSettings} />);
    await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());
    const changed = { ...useSettingsStore.getState().settings, screenBrightness: 42 };
    h.appService.saveBookConfig.mockRejectedValueOnce(new Error('disk full'));
    h.appService.ask.mockImplementationOnce(async () => {
      useSettingsStore.getState().setSettings(changed);
      return true;
    });
    await h.onCloseWindow.mock.calls.at(-1)![0]();

    // The book leaves out what it shares with these, so it needs the same ones.
    expect(h.appService.saveBookConfig.mock.calls.at(-1)![2]).toMatchObject({
      screenBrightness: 42,
    });
    expect(h.appService.saveSettings.mock.calls.at(-1)![0]).toMatchObject({ screenBrightness: 42 });
  });

  // A controller's B with nothing left to close leaves the book the way the
  // toolbar's Go to Library does (#7201), closing a reader window of its own.
  test('goes to the library on a go-to-library event', async () => {
    render(<ReaderContent settings={{} as SystemSettings} />);
    await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());
    expect(h.appService.saveLibraryBooks).not.toHaveBeenCalled();

    await act(async () => {
      await eventDispatcher.dispatch('go-to-library');
    });

    await waitFor(() => expect(h.appService.saveLibraryBooks).toHaveBeenCalled());
  });

  // B is easy to press twice: while the books close, and after that, while the
  // library loads and the reader is still mounted.
  test('leaves once for go-to-library events in a row', async () => {
    render(<ReaderContent settings={{} as SystemSettings} />);
    await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());

    await act(async () => {
      await Promise.all([
        eventDispatcher.dispatch('go-to-library'),
        eventDispatcher.dispatch('go-to-library'),
      ]);
      await eventDispatcher.dispatch('go-to-library');
    });

    expect(h.appService.saveBookConfig).toHaveBeenCalledOnce();
    expect(h.navigate).toHaveBeenCalledOnce();
  });

  test('can leave after an unsaved notebook held it back', async () => {
    render(<ReaderContent settings={{} as SystemSettings} />);
    await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());

    h.notebookSaved.mockReturnValueOnce(false);
    await act(() => eventDispatcher.dispatch('go-to-library'));
    expect(h.navigate).not.toHaveBeenCalled();

    await act(() => eventDispatcher.dispatch('go-to-library'));
    expect(h.navigate).toHaveBeenCalledOnce();
  });

  describe('reading on with the next book of the series (#9242)', () => {
    const next = { ...book, hash: 'h2', title: 'Next' };
    const { initViewState } = useReaderStore.getState();
    const openNext = vi.fn(async () => {});
    beforeEach(() => {
      useLibraryStore.getState().setLibrary([book, next]);
      useReaderStore.setState({ initViewState: openNext });
    });
    afterEach(() => {
      openNext.mockReset();
      useReaderStore.setState({ initViewState });
    });
    const readOn = () => act(() => eventDispatcher.dispatch('read-next-book', { bookHash: 'h2' }));

    test('saves the finished book, then takes its place in the same history entry', async () => {
      const stopReadAloud = vi.fn();
      eventDispatcher.on('tts-stop', stopReadAloud);
      render(<ReaderContent settings={{} as SystemSettings} />);
      await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());
      await readOn();
      eventDispatcher.off('tts-stop', stopReadAloud);
      expect(stopReadAloud.mock.calls.map(([event]) => event.detail)).toEqual([
        { bookKey: 'h1-k1' },
      ]);

      const saved = h.appService.saveLibraryBooks.mock.calls.at(-1)![0] as Book[];
      expect(saved.find((b) => b.hash === 'h1')?.progress).toEqual([29, 39]);
      const { bookKeys, viewStates } = useReaderStore.getState();
      expect(bookKeys).toEqual([expect.stringMatching(/^h2-/)]);
      expect(viewStates['h1-k1']).toBeUndefined();
      expect(openNext).toHaveBeenCalledExactlyOnceWith(h.envConfig, 'h2', bookKeys[0], true);
      expect(h.navigate).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/^\/reader(\/|\?ids=)h2$/),
        expect.anything(),
      );
    });

    test('stays when notebook text is not saved yet', async () => {
      render(<ReaderContent settings={{} as SystemSettings} />);
      await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());
      h.notebookSaved.mockReturnValueOnce(false);
      await readOn();

      expect(useReaderStore.getState().viewStates['h1-k1']).toBeDefined();
      expect(openNext).not.toHaveBeenCalled();
      await readOn();
      expect(openNext).toHaveBeenCalledOnce();
      expect(h.navigate).toHaveBeenCalledOnce();
    });
  });

  // An answer typed in the book's own form fields reaches the store a second
  // after the last keystroke; one typed just before closing must make this save.
  test('saves form answers still waiting for the pause', async () => {
    const answer: BookNote = {
      id: 'form-1',
      type: 'form',
      cfi: 'epubcfi(/6/4!/4/2)',
      note: 'Saturn V',
      createdAt: 2,
      updatedAt: 2,
    };
    const flush = (event: CustomEvent) => {
      const { bookKey } = event.detail as { bookKey: string };
      useBookDataStore.getState().setConfig(bookKey, { booknotes: [answer] });
    };
    eventDispatcher.on('flush-form-fields', flush);
    try {
      render(<ReaderContent settings={{} as SystemSettings} />);
      await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());
      await h.onCloseWindow.mock.calls.at(-1)![0]();

      const config = h.appService.saveBookConfig.mock.calls.at(-1)![1] as BookConfig;
      expect(config.booknotes).toEqual([answer]);
    } finally {
      eventDispatcher.off('flush-form-fields', flush);
    }
  });

  // Only the primary pane of a book saves its config here. A second pane of
  // the same book saves its own waiting answers as it unmounts, which a flush
  // here would leave with nothing to save.
  test("leaves a second pane's form answers to that pane", async () => {
    useReaderStore.setState({
      viewStates: {
        'h1-k1': { key: 'h1-k1', isPrimary: false } as NonNullable<
          ReturnType<ReturnType<typeof useReaderStore.getState>['getViewState']>
        >,
      },
    });
    const flush = vi.fn();
    eventDispatcher.on('flush-form-fields', flush);
    try {
      render(<ReaderContent settings={{} as SystemSettings} />);
      await waitFor(() => expect(h.onCloseWindow).toHaveBeenCalled());
      await h.onCloseWindow.mock.calls.at(-1)![0]();
      expect(flush).not.toHaveBeenCalled();
    } finally {
      eventDispatcher.off('flush-form-fields', flush);
    }
  });
});

describe('ReaderContent subscriptions', () => {
  beforeEach(() => {
    useBookDataStore.setState({
      booksData: {
        h1: {
          id: 'h1',
          book,
          file: null,
          config: { progress: [29, 39], location: 'cfi-29', updatedAt: 1 } as BookConfig,
          bookDoc: {} as NonNullable<
            ReturnType<typeof useBookDataStore.getState>['booksData'][string]
          >['bookDoc'],
          isFixedLayout: false,
        },
      },
    });
    useReaderStore.setState({
      viewStates: {
        'h1-k1': { key: 'h1-k1', isPrimary: true, viewSettings: {} } as NonNullable<
          ReturnType<ReturnType<typeof useReaderStore.getState>['getViewState']>
        >,
      },
    });
  });

  afterEach(async () => {
    cleanup();
    await flushPendingLibrarySave();
  });

  // Every page turn writes the book's progress into its config; the reader below must not
  // re-render for it
  test('a progress write does not re-render it; a new book document does', async () => {
    const onRender = vi.fn();
    const { container } = render(
      <Profiler id='reader' onRender={onRender}>
        <ReaderContent settings={{} as SystemSettings} />
      </Profiler>,
    );
    await waitFor(() => expect(container.querySelector('.reader-content')).not.toBeNull());
    await act(async () => {});
    onRender.mockClear();
    act(() =>
      useBookDataStore.setState((state) => ({
        booksData: {
          ...state.booksData,
          h1: {
            ...state.booksData['h1']!,
            config: { ...state.booksData['h1']!.config!, progress: [30, 39], location: 'cfi-30' },
          },
        },
      })),
    );
    expect(onRender).not.toHaveBeenCalled();
    act(() =>
      useBookDataStore.setState((state) => ({
        booksData: { ...state.booksData, h1: { ...state.booksData['h1']!, bookDoc: null } },
      })),
    );
    expect(onRender).toHaveBeenCalled();
    expect(container.querySelector('.reader-content')).toBeNull();
  });

  // An opening book updates its view state many times (loading, progress, the view); the reader
  // below re-renders only when the first book's view settings come or go
  test('a view state update does not re-render it; view settings going away does', async () => {
    const onRender = vi.fn();
    const { container } = render(
      <Profiler id='reader' onRender={onRender}>
        <ReaderContent settings={{} as SystemSettings} />
      </Profiler>,
    );
    await waitFor(() => expect(container.querySelector('.reader-content')).not.toBeNull());
    await act(async () => {});
    onRender.mockClear();
    const viewState = useReaderStore.getState().viewStates['h1-k1']!;
    act(() =>
      useReaderStore.setState({ viewStates: { 'h1-k1': { ...viewState, loading: false } } }),
    );
    act(() => useReaderStore.setState({ hoveredBookKey: 'h1-k1' }));
    expect(onRender).not.toHaveBeenCalled();
    act(() =>
      useReaderStore.setState({ viewStates: { 'h1-k1': { ...viewState, viewSettings: null } } }),
    );
    expect(onRender).toHaveBeenCalled();
    expect(container.querySelector('.reader-content')).toBeNull();
  });
});
