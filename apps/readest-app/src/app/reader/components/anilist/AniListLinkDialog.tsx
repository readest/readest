'use client';

import clsx from 'clsx';
import { useEffect, useRef, useState } from 'react';
import { MdCheck, MdMenuBook, MdSearch } from 'react-icons/md';

import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import {
  AniListClient,
  getChapterSeries,
  getLastFinishedChapter,
  saveAniListSettings,
  type AniListManga,
} from '@/services/anilist';
import { isWebAppPlatform } from '@/services/environment';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

interface AniListLinkDialogProps {
  bookKey: string;
  onClose: () => void;
}

/**
 * "Link Series" picker for AniList sync. Nothing is sent for a series until it
 * is linked here, and the dialog says which chapter that sends.
 */
const AniListLinkDialog = ({ bookKey, onClose }: AniListLinkDialogProps) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const book = useBookDataStore((state) => state.getBookData(bookKey)?.book);
  const library = useLibraryStore((state) => state.visibleLibrary);
  const series = (book && getChapterSeries(book)) ?? '';
  const linked = settings.anilist.series[series];
  const finished = getLastFinishedChapter(series, library);

  const [query, setQuery] = useState(series);
  const [results, setResults] = useState<AniListManga[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const searchSeq = useRef(0);

  const runSearch = async (text: string) => {
    const seq = ++searchSeq.current;
    setError('');
    setSearching(true);
    try {
      const found = await new AniListClient(settings.anilist.accessToken).searchManga(text);
      if (seq === searchSeq.current) setResults(found);
    } catch (cause) {
      if (seq === searchSeq.current) {
        setError(_(cause instanceof Error ? cause.message : String(cause)));
      }
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  };

  useEffect(() => {
    void runSearch(series);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const linkTo = async (manga: AniListManga) => {
    const { series: links } = useSettingsStore.getState().settings.anilist;
    await saveAniListSettings(envConfig, {
      series: { ...links, [series]: { mediaId: manga.id, title: manga.title, progress: 0 } },
    });
    onClose();
    if (finished) {
      eventDispatcher.dispatch('anilist-push-progress', { bookKey });
    } else {
      eventDispatcher.dispatch('toast', {
        type: 'info',
        message: _('Linked to “{{title}}”', { title: manga.title }),
      });
    }
  };

  const unlink = async () => {
    const { [series]: _removed, ...links } = useSettingsStore.getState().settings.anilist.series;
    await saveAniListSettings(envConfig, { series: links });
  };

  return (
    <Dialog
      id='anilist-link-dialog'
      isOpen
      title={_('Link Series')}
      onClose={onClose}
      boxClassName='sm:h-[80%] sm:min-w-[560px] sm:max-w-[680px]'
      contentClassName='px-6! sm:px-8!'
      useOverlayScroll
    >
      <div className='pb-6 pt-2'>
        <p className='text-neutral-content mb-5 leading-relaxed'>
          {_('Pick the AniList manga that matches “{{series}}”.', { series })}{' '}
          {finished
            ? _(
                'Your list will be updated to chapter {{chapter}}, the last one you finished, and to each chapter you finish after it.',
                { chapter: finished },
              )
            : _('Your list will be updated to each chapter you finish.')}
        </p>

        {linked && (
          <div className='eink-bordered border-base-200 bg-base-100 mb-5 flex min-h-14 items-center gap-3 rounded-lg border px-4 py-3'>
            <div className='min-w-0 flex-1'>
              <p className='text-neutral-content text-[0.85em]'>{_('Currently linked')}</p>
              <p className='truncate font-medium'>{linked.title}</p>
            </div>
            <button
              type='button'
              className='btn btn-ghost btn-sm text-error shrink-0'
              onClick={unlink}
            >
              {_('Unlink')}
            </button>
          </div>
        )}

        <form
          className='mb-4 flex gap-2'
          onSubmit={(event) => {
            event.preventDefault();
            if (query.trim()) void runSearch(query.trim());
          }}
        >
          <input
            type='search'
            className='input eink-bordered settings-content h-10 min-w-0 flex-1 focus:outline-hidden'
            placeholder={_('Search AniList')}
            aria-label={_('Search AniList')}
            spellCheck='false'
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            type='submit'
            className='btn btn-contrast h-10 min-h-10 shrink-0'
            disabled={searching || !query.trim()}
          >
            {searching ? (
              <span className='loading loading-spinner loading-sm' />
            ) : (
              <MdSearch className='h-5 w-5' />
            )}
            {_('Search')}
          </button>
        </form>

        {error && (
          <div
            className='eink-bordered border-error/50 bg-base-100 text-error mb-4 rounded-lg border px-4 py-3'
            role='alert'
          >
            {error}
          </div>
        )}

        {results && results.length === 0 && !searching && (
          <p className='text-neutral-content py-6 text-center'>
            {_('No matching manga found. Try another of its titles.')}
          </p>
        )}

        {results && results.length > 0 && (
          <ul className='eink-bordered border-base-200 bg-base-100 divide-base-200 divide-y rounded-lg border'>
            {results.map((manga) => {
              const isLinked = linked?.mediaId === manga.id;
              return (
                <li key={manga.id} className='overflow-hidden first:rounded-t-lg last:rounded-b-lg'>
                  <button
                    type='button'
                    className={clsx(
                      'hover:bg-base-200/60 flex w-full items-center gap-3 px-4 py-3 text-start',
                      'focus-visible:bg-base-200/60 focus-visible:outline-hidden',
                      'focus-visible:ring-base-content/15 focus-visible:ring-2 focus-visible:ring-inset',
                    )}
                    aria-pressed={isLinked}
                    onClick={() => linkTo(manga)}
                  >
                    <span className='bg-base-200 text-base-content/55 flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xs'>
                      {manga.coverUrl ? (
                        <img
                          src={manga.coverUrl}
                          alt=''
                          loading='lazy'
                          // The web app is cross-origin isolated: only a CORS request loads.
                          crossOrigin={isWebAppPlatform() ? 'anonymous' : undefined}
                          className='h-full w-full object-cover'
                        />
                      ) : (
                        <MdMenuBook className='h-5 w-5' aria-hidden='true' />
                      )}
                    </span>
                    <span className='min-w-0 flex-1'>
                      <span className='line-clamp-2 font-medium'>{manga.title}</span>
                      <span className='text-neutral-content block truncate text-[0.85em]'>
                        {manga.details}
                      </span>
                    </span>
                    {isLinked && <MdCheck className='h-5 w-5 shrink-0' aria-label={_('Linked')} />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
};

export default AniListLinkDialog;
