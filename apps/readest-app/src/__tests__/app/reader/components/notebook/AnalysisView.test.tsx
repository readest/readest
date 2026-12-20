// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import AnalysisView from '@/app/reader/components/notebook/AnalysisView';
import type { AIAnalysisReport } from '@/services/ai/types';

const BOOK_HASH = 'bookhash';

const h = vi.hoisted(() => ({
  // Stable identity: the real store hands back the same object until settings
  // change, and the component memoizes its backend on it.
  settings: {
    aiSettings: { enabled: true, provider: 'ollama', spoilerProtection: false },
  },
  reports: {} as Record<string, unknown>,
  loadedBooks: {} as Record<string, boolean>,
  loadingBooks: {} as Record<string, boolean>,
  loadReports: vi.fn(async () => {}),
  startAnalysis: vi.fn(() => 'started-report'),
  cancelAnalysis: vi.fn(),
  deleteReport: vi.fn(async () => {}),
  digestRuns: {} as Record<string, unknown>,
  loadDigests: vi.fn(async () => {}),
  startDigest: vi.fn(),
  cancelDigest: vi.fn(),
  clipboard: vi.fn(),
  askInChat: vi.fn(),
  progress: {
    pageinfo: { current: 7, total: 20 },
    section: { current: 3, total: 12 },
    sectionLabel: 'Chapter Four',
  } as Record<string, unknown>,
  goTo: vi.fn(),
  isIndexed: vi.fn(async () => true),
  indexBook: vi.fn(
    async (
      _doc: unknown,
      _hash: string,
      options?: { onProgress?: (progress: unknown) => void },
    ) => {
      options?.onProgress?.({ phase: 'embedding', current: 1, total: 2 });
    },
  ),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: h.settings }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => ({
      book: { title: 'Test Book', author: 'Test Author' },
      bookDoc: { toc: [], sections: [{}, {}, {}, {}] },
    }),
  })),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (selector: (s: { getView: () => unknown }) => unknown) =>
    selector({ getView: () => ({ goTo: h.goTo }) }),
}));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => h.progress,
}));

vi.mock('@/store/aiAnalysisStore', () => ({
  useAIAnalysisStore: (
    selector: (s: {
      reports: Record<string, unknown>;
      loadedBooks: Record<string, boolean>;
      loadingBooks: Record<string, boolean>;
      loadReports: typeof h.loadReports;
      startAnalysis: typeof h.startAnalysis;
      cancelAnalysis: typeof h.cancelAnalysis;
      deleteReport: typeof h.deleteReport;
      digestRuns: Record<string, unknown>;
      loadDigests: typeof h.loadDigests;
      startDigest: typeof h.startDigest;
      cancelDigest: typeof h.cancelDigest;
    }) => unknown,
  ) =>
    selector({
      reports: h.reports,
      loadedBooks: h.loadedBooks,
      loadingBooks: h.loadingBooks,
      loadReports: h.loadReports,
      startAnalysis: h.startAnalysis,
      cancelAnalysis: h.cancelAnalysis,
      deleteReport: h.deleteReport,
      digestRuns: h.digestRuns,
      loadDigests: h.loadDigests,
      startDigest: h.startDigest,
      cancelDigest: h.cancelDigest,
    }),
}));

vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: h.clipboard,
}));

vi.mock('@/services/ai/askInChat', () => ({
  askInChat: h.askInChat,
}));

vi.mock('@/services/ai/analysisService', () => ({
  getAnalysisReportId: (bookHash: string, kind: string, sectionIndex?: number) =>
    `${bookHash}:${kind}:${kind === 'chapter' ? (sectionIndex ?? 'unknown') : 'all'}`,
}));

vi.mock('@/services/ai/adapters', () => ({
  LegacyIdbBackend: class {},
  ReedyBackend: class {},
  selectBackend: () => ({
    kind: 'legacy-idb',
    isIndexed: h.isIndexed,
    indexBook: h.indexBook,
    clearBook: vi.fn(),
    searchBook: vi.fn(),
  }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: null }),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    options
      ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
      : key,
}));

vi.mock('@/i18n/i18n', () => ({
  default: { resolvedLanguage: 'en', language: 'en' },
}));

function report(overrides: Partial<AIAnalysisReport> = {}): AIAnalysisReport {
  return {
    id: `${BOOK_HASH}:chapter:3`,
    bookHash: BOOK_HASH,
    bookTitle: 'Test Book',
    kind: 'chapter',
    sectionIndex: 3,
    chapterTitle: 'Chapter Four',
    content: '## Key events\n\nThe protagonist leaves the village.',
    model: 'test-model',
    status: 'complete',
    sources: [],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function renderView() {
  return render(<AnalysisView bookKey={`${BOOK_HASH}-0`} />);
}

beforeEach(() => {
  h.settings.aiSettings.enabled = true;
  h.settings.aiSettings.spoilerProtection = false;
  h.reports = {};
  h.loadedBooks = { [BOOK_HASH]: true };
  h.loadingBooks = {};
  h.isIndexed.mockResolvedValue(true);
  h.loadReports.mockClear();
  h.startAnalysis.mockClear();
  h.cancelAnalysis.mockClear();
  h.deleteReport.mockClear();
  h.indexBook.mockClear();
  h.goTo.mockClear();
  h.digestRuns = {};
  h.loadDigests.mockClear();
  h.startDigest.mockClear();
  h.cancelDigest.mockClear();
  h.clipboard.mockReset();
  h.clipboard.mockResolvedValue(true);
  h.askInChat.mockClear();
});

afterEach(cleanup);

describe('AnalysisView', () => {
  test('defaults to the chapter scope and shows the empty state', () => {
    renderView();

    expect(
      screen.getByRole('button', { name: 'Chapter Analysis' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.getByRole('button', { name: 'Book Analysis' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.getByText('No analysis yet')).toBeTruthy();
    expect(screen.getByText('Chapter Four')).toBeTruthy();
    expect(h.loadReports).toHaveBeenCalledWith(BOOK_HASH, {
      bookTitle: 'Test Book',
      authorName: 'Test Author',
      toc: [],
    });
  });

  test('starts a chapter analysis for the current section', () => {
    renderView();

    fireEvent.click(screen.getByRole('button', { name: /Generate analysis/ }));

    expect(h.startAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'chapter',
        bookHash: BOOK_HASH,
        bookTitle: 'Test Book',
        authorName: 'Test Author',
        sectionIndex: 3,
        chapterTitle: 'Chapter Four',
        currentPage: 7,
        language: 'en',
      }),
    );
  });

  test('starts a whole-book analysis from the book scope', async () => {
    renderView();

    fireEvent.click(screen.getByRole('button', { name: 'Book Analysis' }));
    expect(screen.getByText('Whole book')).toBeTruthy();
    await screen.findByText('No analysis yet');

    fireEvent.click(screen.getByRole('button', { name: /Generate analysis/ }));

    expect(h.startAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'book',
        bookHash: BOOK_HASH,
        backend: expect.objectContaining({ kind: 'legacy-idb' }),
      }),
    );
  });

  test('asks to index the book before a whole-book analysis', async () => {
    h.isIndexed.mockResolvedValue(false);
    renderView();

    fireEvent.click(screen.getByRole('button', { name: 'Book Analysis' }));

    await screen.findByText('Index This Book');
    fireEvent.click(screen.getByRole('button', { name: /Start Indexing/ }));

    await waitFor(() => expect(h.indexBook).toHaveBeenCalled());
    expect(h.indexBook).toHaveBeenCalledWith(
      expect.anything(),
      BOOK_HASH,
      expect.objectContaining({ onProgress: expect.any(Function) }),
    );
    await screen.findByText('No analysis yet');
  });

  test('renders a completed report with markdown, model, coverage and sources', () => {
    h.reports = {
      [`${BOOK_HASH}:chapter:3`]: report({
        coverage: 'The complete current chapter text was analyzed.',
        sources: [
          {
            id: '3-chapter',
            chapterTitle: 'Chapter Four',
            sectionIndex: 3,
            text: 'The protagonist leaves the village.',
            score: 1,
            cfi: '/body/DocFragment[3]',
          },
        ],
      }),
    };

    renderView();

    expect(screen.getByRole('heading', { name: 'Key events' })).toBeTruthy();
    // Once in the report body, once as the source excerpt.
    expect(screen.getAllByText('The protagonist leaves the village.')).toHaveLength(2);
    expect(screen.getByText('test-model')).toBeTruthy();
    expect(screen.getByText('The complete current chapter text was analyzed.')).toBeTruthy();
    expect(screen.getByText(/Sources/)).toBeTruthy();

    fireEvent.click(screen.getByText(/\[S1\]/));
    expect(h.goTo).toHaveBeenCalledWith('/body/DocFragment[3]', { focus: true });
  });

  test('shows a failed report with a retry action', () => {
    h.reports = {
      [`${BOOK_HASH}:chapter:3`]: report({
        status: 'error',
        content: '',
        error: 'Provider unavailable',
      }),
    };

    renderView();

    expect(screen.getByText('Analysis failed')).toBeTruthy();
    expect(screen.getByText('Provider unavailable')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(h.startAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'chapter', sectionIndex: 3 }),
    );
  });

  test('shows a running report and can cancel it', () => {
    h.reports = {
      [`${BOOK_HASH}:chapter:3`]: report({ status: 'running', content: '' }),
    };

    renderView();

    expect(screen.getByText('Analyzing...')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));

    expect(h.cancelAnalysis).toHaveBeenCalledWith(`${BOOK_HASH}:chapter:3`);
  });

  test('switches to the whole-book digest scope', () => {
    renderView();

    fireEvent.click(screen.getByRole('button', { name: 'Digest' }));

    // The scope button and the panel header both read "Digest".
    expect(screen.getAllByText('Digest')).toHaveLength(2);
    expect(screen.getByText('No digest yet')).toBeTruthy();
    expect(h.loadDigests).toHaveBeenCalledWith(BOOK_HASH);
  });

  test('loads the digest up to the current position when spoiler protection is on', () => {
    h.settings.aiSettings.spoilerProtection = true;
    renderView();

    fireEvent.click(screen.getByRole('button', { name: 'Digest' }));

    expect(h.loadDigests).toHaveBeenCalledWith(BOOK_HASH, 3);
  });

  test('hands an analysis question to the AI chat', () => {
    h.reports = { [`${BOOK_HASH}:chapter:3`]: report() };
    renderView();

    fireEvent.click(screen.getByRole('button', { name: /Ask about this analysis/ }));

    expect(h.askInChat).toHaveBeenCalledWith(
      'What happened in chapter 4 "Chapter Four", and why does it matter?',
    );
  });

  test('copies a completed report', async () => {
    h.reports = { [`${BOOK_HASH}:chapter:3`]: report() };
    renderView();

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    await waitFor(() => {
      expect(h.clipboard).toHaveBeenCalledWith(
        '## Key events\n\nThe protagonist leaves the village.',
      );
    });
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  test('asks for AI to be enabled when it is off', () => {
    h.settings.aiSettings.enabled = false;
    renderView();

    expect(screen.getByText('Enable AI in Settings')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Generate analysis/ })).toBeNull();
  });

  test('switches to the search scope instead of a report scope', async () => {
    renderView();

    const scope = screen.getByRole('group', { name: 'Analysis scope' });
    fireEvent.click(within(scope).getByRole('button', { name: 'Search' }));

    expect(await screen.findByText('Enter a query to search semantically')).toBeTruthy();
    expect(screen.getByRole('searchbox')).toBeTruthy();
    expect(screen.queryByText('No analysis yet')).toBeNull();
    expect(screen.queryByRole('button', { name: /Generate analysis/ })).toBeNull();
  });
});
