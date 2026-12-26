'use client';

import clsx from 'clsx';
import { useEffect, useRef, useState } from 'react';
import { MdCheck, MdMenuBook, MdSearch } from 'react-icons/md';

import { recordNeoDBLinkChoice } from '@/app/reader/hooks/useNeoDBSync';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { NeoDBClient, type NeoDBBookCandidate } from '@/services/neodb';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { NeoDBBookLink } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

interface NeoDBLinkDialogProps {
  bookKey: string;
  onClose: () => void;
}

/**
 * "Link Book" picker for NeoDB sync, for a book the automatic match missed or
 * got wrong. Takes a title, author or ISBN, or a link NeoDB can import from.
 * The choice is stored in the book config and wins over the automatic match.
 */
const NeoDBLinkDialog = ({ bookKey, onClose }: NeoDBLinkDialogProps) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const getConfig = useBookDataStore((state) => state.getConfig);
  const getBookData = useBookDataStore((state) => state.getBookData);
  const setConfig = useBookDataStore((state) => state.setConfig);
  const saveConfig = useBookDataStore((state) => state.saveConfig);
  const book = getBookData(bookKey)?.book;
  const server = settings.neodb?.server ?? '';
  const saved = getConfig(bookKey)?.neodb;
  const linked = saved?.server === server ? saved : null;

  // An ISBN finds the exact edition; NeoDB lists every edition of a title.
  const [query, setQuery] = useState(() => book?.metadata?.isbn || book?.title?.trim() || '');
  const [results, setResults] = useState<NeoDBBookCandidate[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const searchSeq = useRef(0);

  const runSearch = async (text: string) => {
    const seq = ++searchSeq.current;
    setError('');
    setSearching(true);
    try {
      const found = await new NeoDBClient(settings.neodb).searchBooks(text);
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
    if (query) void runSearch(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = async (picked: NeoDBBookLink | undefined, message: string) => {
    setError('');
    setBusy(true);
    try {
      const current = getConfig(bookKey);
      if (!current) throw new Error(_('Book configuration is unavailable'));
      // Picking the linked book again keeps the record of the notes posted to
      // it, read now: a sync may have added to it while the dialog was open.
      const stored = current.neodb;
      const link =
        picked && stored?.notes && picked.server === stored.server && picked.uuid === stored.uuid
          ? { ...picked, notes: stored.notes }
          : picked;
      // In the book config before the save, and recorded as the reader's
      // choice, so a sync ending meanwhile leaves it alone.
      setConfig(bookKey, { neodb: link });
      recordNeoDBLinkChoice(bookKey);
      await saveConfig(
        envConfig,
        bookKey,
        { ...current, neodb: link, updatedAt: Date.now() },
        settings,
      );
      eventDispatcher.dispatch('toast', { type: 'info', message });
      onClose();
    } catch (cause) {
      setError(_(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setBusy(false);
    }
  };

  const linkTo = (candidate: NeoDBBookCandidate) =>
    persist(
      { server, uuid: candidate.uuid, title: candidate.title },
      _('Linked to “{{title}}”', { title: candidate.title }),
    );

  const unlink = () =>
    persist(undefined, _('NeoDB link removed. The next sync will match the book again.'));

  return (
    <Dialog
      id='neodb-link-dialog'
      isOpen
      dismissible={!busy}
      title={_('Link NeoDB Book')}
      onClose={onClose}
      boxClassName='sm:h-[80%] sm:min-w-[560px] sm:max-w-[680px]'
      contentClassName='px-6! sm:px-8!'
      useOverlayScroll
    >
      <div className='pb-6 pt-2'>
        <div className='mb-5'>
          <h2 className='mb-1.5 text-lg font-semibold tracking-tight'>{_('Link NeoDB Book')}</h2>
          <p className='text-neutral-content leading-relaxed'>
            {_(
              'Pick the NeoDB book that matches “{{book}}”. Reading progress and notes will sync to it.',
              { book: book?.title ?? '' },
            )}
          </p>
        </div>

        {linked && (
          <div className='eink-bordered border-base-200 bg-base-100 mb-5 flex min-h-14 items-center gap-3 rounded-lg border px-4 py-3'>
            <div className='min-w-0 flex-1'>
              <p className='text-neutral-content text-[0.85em]'>{_('Currently linked')}</p>
              <p className='truncate font-medium'>{linked.title}</p>
            </div>
            <button
              type='button'
              className='btn btn-ghost btn-sm text-error shrink-0'
              disabled={busy}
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
            placeholder={_('Search NeoDB, or paste a link')}
            aria-label={_('Search NeoDB, or paste a link')}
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
            {_('No matching books found. Try a different title or author.')}
          </p>
        )}

        {results && results.length > 0 && (
          <ul className='eink-bordered border-base-200 bg-base-100 divide-base-200 divide-y rounded-lg border'>
            {results.map((candidate) => {
              const isLinked = linked?.uuid === candidate.uuid;
              return (
                <li
                  key={candidate.uuid}
                  className='overflow-hidden first:rounded-t-lg last:rounded-b-lg'
                >
                  <button
                    type='button'
                    className={clsx(
                      'hover:bg-base-200/60 flex w-full items-center gap-3 px-4 py-3 text-start',
                      'focus-visible:bg-base-200/60 focus-visible:outline-hidden',
                      'focus-visible:ring-base-content/15 focus-visible:ring-2 focus-visible:ring-inset',
                      'disabled:cursor-not-allowed disabled:opacity-60',
                    )}
                    aria-pressed={isLinked}
                    disabled={busy}
                    onClick={() => linkTo(candidate)}
                  >
                    <span className='bg-base-200 text-base-content/55 flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xs'>
                      {candidate.coverUrl ? (
                        <img
                          src={candidate.coverUrl}
                          alt=''
                          loading='lazy'
                          className='h-full w-full object-cover'
                        />
                      ) : (
                        <MdMenuBook className='h-5 w-5' aria-hidden='true' />
                      )}
                    </span>
                    <span className='min-w-0 flex-1'>
                      <span className='block truncate font-medium'>{candidate.title}</span>
                      <span className='text-neutral-content block truncate text-[0.85em]'>
                        {[candidate.author, candidate.edition].filter(Boolean).join(' · ')}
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

export default NeoDBLinkDialog;
