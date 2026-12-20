// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { AnalysisDigest } from '@/app/reader/components/notebook/AnalysisDigest';
import type { BookDoc } from '@/libs/document';
import type { BookDigest, ChapterDigest, VolumeDigest } from '@/services/ai/digest/types';
import type { DigestRunState } from '@/store/aiAnalysisStore';
import type { AppService } from '@/types/system';

const h = vi.hoisted(() => ({
  digestRuns: {} as Record<string, DigestRunState>,
  loadDigests: vi.fn(async () => {}),
  goTo: vi.fn(),
  search: vi.fn(),
  clipboard: vi.fn(),
  askInChat: vi.fn(),
  saveFile: vi.fn(async () => true),
}));

vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: h.clipboard,
}));

vi.mock('@/services/ai/askInChat', () => ({
  askInChat: h.askInChat,
}));

vi.mock('@/store/aiAnalysisStore', () => ({
  useAIAnalysisStore: (
    selector: (state: {
      digestRuns: Record<string, DigestRunState>;
      loadDigests: typeof h.loadDigests;
    }) => unknown,
  ) => selector({ digestRuns: h.digestRuns, loadDigests: h.loadDigests }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (selector: (state: { getView: () => unknown }) => unknown) =>
    selector({ getView: () => ({ goTo: h.goTo, search: h.search, clearSearch: vi.fn() }) }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    options
      ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
      : key,
}));

const bookDoc = {
  sections: [{ cfi: '/body/0' }, { cfi: '/body/1' }, { cfi: '/body/2' }],
} as unknown as BookDoc;

const book: BookDigest = {
  kind: 'book',
  id: 'bookhash:book',
  bookHash: 'bookhash',
  bookTitle: 'Test Book',
  logline: 'A hero rises against the tide.',
  themes: ['growth', 'loyalty'],
  characterArcs: [{ name: 'Mira', change: 'becomes the leader' }],
  structure: [{ part: 'One', summary: 'the journey begins' }],
  threads: ['who burned the village'],
  volumeIds: ['bookhash:volume:0-1'],
  model: 'digest-model',
  createdAt: 1,
  updatedAt: 2,
};

const volume: VolumeDigest = {
  kind: 'volume',
  id: 'bookhash:volume:0-1',
  bookHash: 'bookhash',
  from: 0,
  to: 1,
  summary: 'The company leaves the valley.',
  arcs: ['the crossing'],
  characters: [{ name: 'Mira', change: 'hardens' }],
  threads: ['the sealed letter'],
  chapterIds: ['bookhash:chapter:0', 'bookhash:chapter:1'],
  model: 'digest-model',
  createdAt: 1,
  updatedAt: 2,
};

const chapter: ChapterDigest = {
  kind: 'chapter',
  id: 'bookhash:chapter:1',
  bookHash: 'bookhash',
  sectionIndex: 1,
  chapterTitle: 'Chapter Two',
  contentHash: 'v1-1-10',
  status: 'complete',
  summary: 'They cross the river under fire.',
  characters: [],
  events: [{ text: 'The bridge burns', importance: 3 }],
  foreshadowing: { planted: [], paid: [] },
  quotes: [],
  model: 'digest-model',
  createdAt: 1,
  updatedAt: 2,
};

const failedChapter: ChapterDigest = {
  ...chapter,
  id: 'bookhash:chapter:2',
  sectionIndex: 2,
  chapterTitle: 'Chapter Three',
  status: 'failed',
  summary: '',
  error: 'Inappropriate input/output rejected for security reasons',
  failureReason: 'content-policy',
};

function run(overrides: Partial<DigestRunState> = {}): DigestRunState {
  return {
    status: 'idle',
    phase: null,
    done: 0,
    total: 0,
    chapters: [],
    volumes: [],
    book: null,
    failedSections: [],
    coverage: null,
    updatedAt: 1,
    ...overrides,
  };
}

function renderDigest(
  props: Partial<{
    aiEnabled: boolean;
    canGenerate: boolean;
    onGenerate: (upToSection?: number) => void;
    spoilerProtection: boolean;
    sectionIndex: number;
    appService: { saveFile: typeof h.saveFile } | null;
  }> = {},
) {
  const onGenerate = props.onGenerate ?? vi.fn();
  render(
    <AnalysisDigest
      bookKey='bookhash-0'
      bookHash='bookhash'
      bookDoc={bookDoc}
      sectionIndex={props.sectionIndex ?? 1}
      spoilerProtection={props.spoilerProtection ?? false}
      aiEnabled={props.aiEnabled ?? true}
      canGenerate={props.canGenerate ?? true}
      onGenerate={onGenerate}
      appService={(props.appService ?? null) as unknown as AppService | null}
    />,
  );
  return { onGenerate };
}

beforeEach(() => {
  h.digestRuns = {};
  h.loadDigests.mockClear();
  h.goTo.mockClear();
  h.clipboard.mockReset();
  h.clipboard.mockResolvedValue(true);
  h.askInChat.mockClear();
  h.search.mockReset();
  h.search.mockImplementation(async function* () {
    yield {
      index: 1,
      label: 'Chapter Two',
      subitems: [{ cfi: '/body/1!/4/2', excerpt: {} }],
    };
  });
});

afterEach(cleanup);

describe('AnalysisDigest', () => {
  test('shows the empty state and starts a digest', () => {
    const onGenerate = vi.fn();
    renderDigest({ onGenerate });

    expect(screen.getByText('No digest yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Generate digest/ }));

    expect(onGenerate).toHaveBeenCalledOnce();
    expect(h.loadDigests).toHaveBeenCalledWith('bookhash');
  });

  test('defaults to read-so-far when spoiler protection is on', () => {
    const onGenerate = vi.fn();
    renderDigest({ onGenerate, spoilerProtection: true, sectionIndex: 1 });

    expect(screen.getByRole('button', { name: 'Read so far' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(h.loadDigests).toHaveBeenCalledWith('bookhash', 1);

    fireEvent.click(screen.getByRole('button', { name: /Generate digest/ }));
    expect(onGenerate).toHaveBeenCalledWith(1, 'standard');
  });

  test('warns before a whole-book digest and estimates its calls', () => {
    const onGenerate = vi.fn();
    renderDigest({ onGenerate, spoilerProtection: true, sectionIndex: 1 });

    fireEvent.click(screen.getByRole('button', { name: 'Whole book' }));
    fireEvent.click(screen.getByRole('button', { name: /Generate digest/ }));

    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.getByText(/including chapters you have not read yet/)).toBeTruthy();
    expect(screen.getByText(/About 5 model calls/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onGenerate).toHaveBeenCalledWith(undefined, 'standard');
  });

  test('runs with the chosen summary style', () => {
    const onGenerate = vi.fn();
    renderDigest({ onGenerate, spoilerProtection: false });

    fireEvent.change(screen.getByLabelText('Summary style'), { target: { value: 'brief' } });
    fireEvent.click(screen.getByRole('button', { name: /Generate digest/ }));

    expect(onGenerate).toHaveBeenCalledWith(undefined, 'brief');
  });

  test('jumps to a quote inside its chapter', async () => {
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        book,
        volumes: [volume],
        chapters: [{ ...chapter, quotes: ['We ride at dawn.'] }],
        coverage: { total: 1, completed: 1, skipped: 0, failed: [] },
      }),
    };

    renderDigest();

    fireEvent.click(screen.getByRole('button', { name: /We ride at dawn/ }));

    await waitFor(() => {
      expect(h.search).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'section', index: 1, query: 'We ride at dawn.' }),
      );
      expect(h.goTo).toHaveBeenCalledWith('/body/1!/4/2', { focus: true });
    });
  });

  test('jumps to the first mention of a character', async () => {
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        book,
        volumes: [volume],
        chapters: [{ ...chapter, characters: [{ name: 'Mira', change: 'takes command' }] }],
        coverage: { total: 1, completed: 1, skipped: 0, failed: [] },
      }),
    };

    renderDigest();

    fireEvent.click(screen.getByRole('button', { name: 'Mira' }));

    await waitFor(() => {
      expect(h.search).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'section', index: 1, query: 'Mira' }),
      );
      expect(h.goTo).toHaveBeenCalledWith('/body/1!/4/2', { focus: true });
    });
  });

  test('falls back to the chapter when the quote is not found', async () => {
    h.search.mockImplementation(async function* () {
      yield* [];
    });
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        book,
        volumes: [volume],
        chapters: [{ ...chapter, quotes: ['We ride at dawn.'] }],
        coverage: { total: 1, completed: 1, skipped: 0, failed: [] },
      }),
    };

    renderDigest();

    fireEvent.click(screen.getByRole('button', { name: /We ride at dawn/ }));

    await waitFor(() => {
      expect(h.goTo).toHaveBeenCalledWith('/body/1', { focus: true });
    });
  });

  test('shows chapter progress with the current chapter', () => {
    h.digestRuns = {
      bookhash: run({
        status: 'running',
        phase: 'chapter',
        done: 3,
        total: 10,
        detail: 'Chapter Four',
      }),
    };

    renderDigest();

    expect(screen.getByText('Summarizing chapters...')).toBeTruthy();
    expect(screen.getByText('3 / 10 chapters')).toBeTruthy();
    expect(screen.getByText('Chapter Four')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('30');
  });

  test('shows volume progress', () => {
    h.digestRuns = {
      bookhash: run({ status: 'running', phase: 'volume', done: 0, total: 2, detail: '1–10' }),
    };

    renderDigest();

    expect(screen.getByText('Merging volumes...')).toBeTruthy();
    expect(screen.getByText('0 / 2 volumes')).toBeTruthy();
  });

  test('renders the book digest, volumes and chapters', () => {
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        done: 1,
        total: 1,
        book,
        volumes: [volume],
        chapters: [chapter, failedChapter],
        failedSections: [2],
      }),
    };

    renderDigest();

    expect(screen.getByText('A hero rises against the tide.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Themes' })).toBeTruthy();
    expect(screen.getByText('growth')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Character arcs' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Structure' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Open threads' })).toBeTruthy();

    expect(screen.getByText('Chapters 1–2')).toBeTruthy();
    expect(screen.getByText('The company leaves the valley.')).toBeTruthy();
    expect(screen.getByText(/Chapter Two/)).toBeTruthy();
    expect(screen.getByText('They cross the river under fire.')).toBeTruthy();
    expect(
      screen.getByText('Inappropriate input/output rejected for security reasons'),
    ).toBeTruthy();
    expect(screen.getByText('1 chapters failed.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'The bridge burns' }));
    expect(h.goTo).toHaveBeenCalledWith('/body/1', { focus: true });
  });

  test('hands a chapter question to the AI chat', () => {
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        book,
        volumes: [volume],
        chapters: [chapter],
        coverage: { total: 1, completed: 1, skipped: 0, failed: [] },
      }),
    };

    renderDigest();
    fireEvent.click(screen.getByRole('button', { name: /Ask about this chapter/ }));

    expect(h.askInChat).toHaveBeenCalledWith(
      'What happened in chapter 2 "Chapter Two", and why does it matter?',
    );
  });

  test('hands a digest question to the AI chat', () => {
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        book,
        volumes: [volume],
        chapters: [chapter],
        coverage: { total: 1, completed: 1, skipped: 0, failed: [] },
      }),
    };

    renderDigest();
    fireEvent.click(screen.getByRole('button', { name: /Ask about this digest/ }));

    expect(h.askInChat).toHaveBeenCalledWith(
      'Summarize the key characters and unresolved threads in "Test Book".',
    );
  });

  test('copies the whole digest as Markdown', async () => {
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        book,
        volumes: [volume],
        chapters: [
          { ...chapter, quotes: ['We ride at dawn.'], characters: [{ name: 'Mira', change: '' }] },
        ],
        coverage: { total: 1, completed: 1, skipped: 0, failed: [] },
      }),
    };

    renderDigest();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

    await waitFor(() => expect(h.clipboard).toHaveBeenCalledOnce());
    const markdown = h.clipboard.mock.calls[0]![0] as string;
    expect(markdown).toContain('A hero rises against the tide.');
    expect(markdown).toContain('The company leaves the valley.');
    expect(markdown).toContain('They cross the river under fire.');
    expect(markdown).toContain('We ride at dawn.');
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  test('warns when the digest only covers part of the book', () => {
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        book,
        volumes: [volume],
        chapters: [chapter, failedChapter],
        failedSections: [2],
        coverage: {
          total: 20,
          completed: 11,
          skipped: 0,
          failed: [{ sectionIndex: 2, reason: 'content-policy' }],
        },
      }),
    };

    renderDigest();

    const banner = screen.getByText('Covered 11 of 20 sections').closest('[data-digest-coverage]');
    expect(banner?.getAttribute('data-digest-coverage')).toBe('partial');
    expect(screen.getByText('1 sections blocked by content policy')).toBeTruthy();
    expect(screen.getByText('(content policy)')).toBeTruthy();
  });

  test('shows a quiet banner when every section is covered', () => {
    h.digestRuns = {
      bookhash: run({
        status: 'complete',
        phase: 'book',
        book,
        volumes: [volume],
        chapters: [chapter],
        coverage: { total: 1, completed: 1, skipped: 0, failed: [] },
      }),
    };

    renderDigest();

    const banner = screen.getByText('Covered 1 of 1 sections').closest('[data-digest-coverage]');
    expect(banner?.getAttribute('data-digest-coverage')).toBe('complete');
  });

  test('shows a failure with a retry action', () => {
    h.digestRuns = {
      bookhash: run({ status: 'error', error: 'Provider unavailable' }),
    };
    const onGenerate = vi.fn();

    renderDigest({ onGenerate });

    expect(screen.getByText('Digest failed')).toBeTruthy();
    expect(screen.getByText('Provider unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));

    expect(onGenerate).toHaveBeenCalledOnce();
  });

  test('keeps completed chapters after a cancellation', () => {
    h.digestRuns = {
      bookhash: run({ status: 'cancelled', chapters: [chapter] }),
    };

    renderDigest();

    expect(screen.getByText('Digest cancelled')).toBeTruthy();
    expect(screen.getByText('The digest was cancelled. Completed chapters are kept.')).toBeTruthy();
    expect(screen.getByText('They cross the river under fire.')).toBeTruthy();
  });

  test('asks for AI to be enabled when it is off', () => {
    renderDigest({ aiEnabled: false });

    expect(screen.getByText('Enable AI in Settings')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Generate digest/ })).toBeNull();
  });

  test('switches the digest panel to the timeline', () => {
    h.digestRuns = {
      bookhash: run({ status: 'complete', book, chapters: [chapter], volumes: [volume] }),
    };

    renderDigest();
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }));

    expect(screen.getByText('The bridge burns')).toBeTruthy();
    expect(screen.queryByText('A hero rises against the tide.')).toBeNull();
  });

  test('switches the digest panel to the foreshadowing ledger', () => {
    h.digestRuns = {
      bookhash: run({ status: 'complete', book, chapters: [chapter], volumes: [volume] }),
    };

    renderDigest();
    fireEvent.click(screen.getByRole('button', { name: 'Foreshadowing' }));

    expect(screen.getByText('No foreshadowing was recorded in this digest yet.')).toBeTruthy();
  });

  test('saves the digest as a markdown file', async () => {
    h.digestRuns = {
      bookhash: run({ status: 'complete', book, chapters: [chapter], volumes: [volume] }),
    };

    renderDigest({ appService: { saveFile: h.saveFile } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(h.saveFile).toHaveBeenCalledWith(
        'Test Book-digest.md',
        expect.stringContaining('A hero rises against the tide.'),
        { mimeType: 'text/markdown' },
      ),
    );
    expect(await screen.findByText('Saved')).toBeTruthy();
  });
});
