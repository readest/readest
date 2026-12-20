'use client';

import React, { useCallback, useState } from 'react';
import { BookOpenIcon, Loader2Icon, RotateCwIcon, SearchIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import type { RetrievalBackend, SearchBookResult } from '@/services/ai/adapters';
import { getTopKForChunkCount } from '@/services/ai/rag/topK';
import type { AISettings, EmbeddingProgress } from '@/services/ai/types';

interface AnalysisSearchProps {
  backend: RetrievalBackend | null;
  aiSettings: AISettings | undefined;
  bookHash: string;
  /** Reader position, used to keep results behind the spoiler bound. */
  currentPage: number;
  spoilerProtection: boolean;
  /** Index state is owned by the parent so switching scopes keeps it. */
  indexed: boolean;
  isIndexing: boolean;
  indexProgress: EmbeddingProgress | null;
  indexError: string | null;
  onIndex: () => void | Promise<void>;
  onOpenResult: (result: SearchBookResult) => void;
}

/**
 * Semantic/keyword search over the same retrieval index the book analysis
 * uses. No model is involved: the query is embedded and matched, then the
 * result jumps to the passage.
 */
export const AnalysisSearch: React.FC<AnalysisSearchProps> = ({
  backend,
  aiSettings,
  bookHash,
  currentPage,
  spoilerProtection,
  indexed,
  isIndexing,
  indexProgress,
  indexError,
  onIndex,
  onOpenResult,
}) => {
  const _ = useTranslation();
  const [query, setQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [response, setResponse] = useState<Awaited<
    ReturnType<RetrievalBackend['searchBook']>
  > | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSearch = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = query.trim();
      if (!trimmed || !backend || !aiSettings) return;

      setIsSearching(true);
      setHasSearched(true);
      setError(null);
      try {
        const stats = await backend.getIndexStats?.(bookHash);
        const result = await backend.searchBook(trimmed, bookHash, {
          topK: getTopKForChunkCount(stats?.chunkCount ?? 0, aiSettings),
          spoilerBoundPosition: spoilerProtection ? currentPage : undefined,
        });
        setResponse(result);
      } catch (err) {
        setResponse(null);
        setError(_('Search failed. Check your AI settings and try again.'));
        console.error('[AI] search failed', err);
      } finally {
        setIsSearching(false);
      }
    },
    [_, aiSettings, backend, bookHash, currentPage, query, spoilerProtection],
  );

  const results =
    response?.status === 'ok' || response?.status === 'degraded' ? response.results : [];
  const degraded = response?.status === 'degraded';

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <form onSubmit={(event) => void handleSearch(event)} className='flex shrink-0 gap-2'>
        <label htmlFor='analysis-search-input' className='sr-only'>
          {_('Search this book')}
        </label>
        <input
          id='analysis-search-input'
          type='search'
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={_('Enter a keyword or semantic query...')}
          className='border-base-300 bg-base-100 focus:border-primary eink-bordered h-9 min-w-0 flex-1 rounded-lg border px-3 text-sm outline-hidden'
          autoComplete='off'
          disabled={isIndexing || !backend}
        />
        <button
          type='submit'
          aria-label={_('Search')}
          title={_('Search')}
          disabled={!query.trim() || isSearching || isIndexing || !backend}
          className='bg-primary text-primary-content hover:bg-primary/90 flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40'
        >
          {isSearching ? (
            <Loader2Icon className='size-4 animate-spin' />
          ) : (
            <SearchIcon className='size-4' />
          )}
        </button>
      </form>

      <div className='min-h-0 flex-1 overflow-y-auto pt-2' aria-live='polite'>
        {!backend || !aiSettings ? (
          <SearchNotice text={_('Search is unavailable. Check your AI settings.')} />
        ) : indexError ? (
          <div role='alert' className='flex flex-col items-center gap-3 px-4 py-6 text-center'>
            <p className='text-base-content text-sm font-medium'>{_('Indexing failed')}</p>
            <p className='text-base-content/55 max-h-24 overflow-y-auto text-xs'>{indexError}</p>
            <Button size='sm' className='h-8 text-xs' onClick={() => void onIndex()}>
              <RotateCwIcon className='mr-1.5 size-3.5' />
              {_('Retry indexing')}
            </Button>
          </div>
        ) : isIndexing ? (
          <div className='flex flex-col items-center gap-2 px-4 py-6 text-center'>
            <Loader2Icon className='text-primary size-5 animate-spin' />
            <p className='text-base-content/55 text-xs'>
              {indexProgress
                ? _('Indexing... {{current}}/{{total}}', {
                    current: indexProgress.current,
                    total: indexProgress.total,
                  })
                : _('Indexing this book...')}
            </p>
          </div>
        ) : error ? (
          <SearchNotice text={error} />
        ) : !indexed ? (
          <div className='flex flex-col items-center gap-3 px-4 py-6 text-center'>
            <BookOpenIcon className='text-base-content/30 size-7' />
            <p className='text-base-content/55 text-sm'>
              {_('Index this book to enable semantic search')}
            </p>
            <Button size='sm' className='h-8 text-xs' onClick={() => void onIndex()}>
              {_('Start Indexing')}
            </Button>
          </div>
        ) : !hasSearched ? (
          <SearchNotice text={_('Enter a query to search semantically')} />
        ) : isSearching ? (
          <SearchNotice icon='loading' text={_('Searching...')} />
        ) : response?.status === 'empty_index' ? (
          <SearchNotice
            text={_('This book has no extractable text, so search cannot find passages.')}
          />
        ) : response?.status === 'stale_index' ? (
          <div className='flex flex-col items-center gap-3 px-4 py-6 text-center'>
            <p className='text-base-content/55 text-sm'>
              {_('The index uses a different embedding model. Re-index this book to search.')}
            </p>
            <Button size='sm' className='h-8 text-xs' onClick={() => void onIndex()}>
              {_('Re-index Book')}
            </Button>
          </div>
        ) : results.length === 0 ? (
          <div className='flex flex-col gap-2'>
            {degraded && <DegradedNotice />}
            <SearchNotice text={_('No matching passages')} />
          </div>
        ) : (
          <div className='flex flex-col gap-2'>
            {degraded && <DegradedNotice />}
            <ul className='space-y-2 pb-2'>
              {results.map((result) => (
                <li key={result.id}>
                  <button
                    type='button'
                    onClick={() => onOpenResult(result)}
                    className='border-base-300 bg-base-100 hover:border-primary/40 hover:bg-base-200/60 w-full rounded-lg border p-2.5 text-left transition-colors'
                  >
                    <div className='text-base-content/55 mb-1 flex items-center justify-between gap-2 text-[11px]'>
                      <span className='truncate'>
                        {result.chapterTitle ||
                          _('Section {{index}}', { index: result.sectionIndex + 1 })}
                      </span>
                      <span className='shrink-0 font-mono'>{result.score.toFixed(2)}</span>
                    </div>
                    <p className='text-base-content line-clamp-3 text-xs leading-5'>
                      {result.text}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};

function DegradedNotice() {
  const _ = useTranslation();
  return (
    <div className='border-warning/30 bg-warning/10 text-warning rounded-lg border px-3 py-2 text-xs'>
      {_('Vector search is temporarily unavailable. Showing text-match results.')}
    </div>
  );
}

function SearchNotice({ text, icon }: { text: string; icon?: 'loading' }) {
  return (
    <div className='text-base-content/45 flex flex-col items-center gap-2 px-5 py-6 text-center text-sm'>
      {icon === 'loading' && <Loader2Icon className='size-5 animate-spin' />}
      <p>{text}</p>
    </div>
  );
}
