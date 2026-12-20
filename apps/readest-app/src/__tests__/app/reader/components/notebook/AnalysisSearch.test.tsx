// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { AnalysisSearch } from '@/app/reader/components/notebook/AnalysisSearch';
import type { RetrievalBackend } from '@/services/ai/adapters';
import type { AISettings } from '@/services/ai/types';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    options
      ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
      : key,
}));

const aiSettings = { enabled: true } as AISettings;

function backendWith(searchBook: RetrievalBackend['searchBook']): RetrievalBackend {
  return {
    kind: 'legacy-idb',
    isIndexed: vi.fn(async () => true),
    getIndexStats: vi.fn(async () => null),
    indexBook: vi.fn(async () => {}),
    clearBook: vi.fn(async () => {}),
    searchBook,
  };
}

const result = {
  id: 'chunk-1',
  text: 'The gate fell at dusk.',
  chapterTitle: 'The Gate',
  sectionIndex: 1,
  score: 0.82,
};

function renderSearch(overrides: Partial<ComponentProps<typeof AnalysisSearch>> = {}) {
  const props: ComponentProps<typeof AnalysisSearch> = {
    backend: backendWith(async () => ({ status: 'ok', results: [result] })),
    aiSettings,
    bookHash: 'bookhash',
    currentPage: 3,
    spoilerProtection: true,
    indexed: true,
    isIndexing: false,
    indexProgress: null,
    indexError: null,
    onIndex: vi.fn(),
    onOpenResult: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<AnalysisSearch {...props} />) };
}

afterEach(cleanup);

describe('AnalysisSearch', () => {
  test('prompts to index a book that has no index yet', () => {
    const onIndex = vi.fn();
    renderSearch({ indexed: false, onIndex });

    expect(screen.getByText('Index this book to enable semantic search')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start Indexing' }));
    expect(onIndex).toHaveBeenCalled();
  });

  test('runs the query against the backend and shows the passages', async () => {
    const searchBook = vi.fn(async () => ({ status: 'ok' as const, results: [result] }));
    renderSearch({ backend: backendWith(searchBook) });

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'gate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() => expect(searchBook).toHaveBeenCalled());
    expect(searchBook).toHaveBeenCalledWith('gate', 'bookhash', {
      topK: expect.any(Number),
      spoilerBoundPosition: 3,
    });
    expect(await screen.findByText('The gate fell at dusk.')).toBeTruthy();
    expect(screen.getByText('The Gate')).toBeTruthy();
  });

  test('keeps the spoiler bound off when the reader disabled protection', async () => {
    const searchBook = vi.fn(async () => ({ status: 'ok' as const, results: [result] }));
    renderSearch({
      backend: backendWith(searchBook),
      spoilerProtection: false,
    });

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'gate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() =>
      expect(searchBook).toHaveBeenCalledWith('gate', 'bookhash', {
        topK: expect.any(Number),
        spoilerBoundPosition: undefined,
      }),
    );
  });

  test('hands the clicked passage back to the reader', async () => {
    const onOpenResult = vi.fn();
    renderSearch({ onOpenResult });

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'gate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByText('The gate fell at dusk.'));

    expect(onOpenResult).toHaveBeenCalledWith(result);
  });

  test('says so when nothing matches', async () => {
    renderSearch({
      backend: backendWith(async () => ({ status: 'ok' as const, results: [] })),
    });

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    expect(await screen.findByText('No matching passages')).toBeTruthy();
  });

  test('warns when only text matching is available', async () => {
    renderSearch({
      backend: backendWith(async () => ({ status: 'degraded' as const, results: [result] })),
    });

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'gate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    expect(
      await screen.findByText(
        'Vector search is temporarily unavailable. Showing text-match results.',
      ),
    ).toBeTruthy();
  });

  test('offers a retry when indexing failed', () => {
    const onIndex = vi.fn();
    renderSearch({ indexError: 'network down', onIndex });

    expect(screen.getByText('Indexing failed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry indexing' }));
    expect(onIndex).toHaveBeenCalled();
  });
});
