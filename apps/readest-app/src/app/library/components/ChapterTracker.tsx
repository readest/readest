import { MdExpandMore, MdOutlineSync, MdOutlineSyncProblem } from 'react-icons/md';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { BoxedList, SettingsSwitchRow } from '@/components/settings/primitives';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import {
  AniListUnavailable,
  finishedThrough,
  lookup,
  ProgressReset,
  report,
  type Link,
} from '@/services/chapterTracker';
import type { Book } from '@/types/book';

const sessions = new Map<string, { link: Link; token: string }>();

function sessionToken(key: string, current?: Link) {
  const session = sessions.get(key);
  if (!session || !current) return '';
  const { viewer, media, entry } = session.link;
  return current.viewer === viewer && current.media === media && current.entry === entry
    ? session.token
    : '';
}

function saved(key: string): Link | undefined {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? undefined;
  } catch {
    return;
  }
}
export default function ChapterTracker({ books, edition }: { books: Book[]; edition: string }) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const series = books[0]?.metadata?.series?.trim();
  const key = 'comic-tracker:' + JSON.stringify([series, edition]);
  const [link, setLink] = useState(() => saved(key));
  const [token, setToken] = useState(() => sessionToken(key, link));
  const [id, setId] = useState(link ? String(link.media) : '');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; chapter?: number; retry?: boolean }>();
  const [online, setOnline] = useState(navigator.onLine);
  const [confirmed, setConfirmed] = useState(!!token);
  const active = useRef<AbortController | null>(null);
  const progress = link?.progress;
  const { target, unknown, skip } = useMemo(
    () => (progress === undefined ? { target: 0 } : finishedThrough(books, progress)),
    [books, progress],
  );
  const review = unknown !== undefined || !!skip;
  const preview = JSON.stringify([target, unknown, skip]);
  const latestPreview = useRef(preview);
  useLayoutEffect(() => {
    latestPreview.current = preview;
  }, [preview]);
  const remember = (value: Link) => {
    localStorage.setItem(key, JSON.stringify(value));
    sessions.set(key, { link: value, token });
    setConfirmed(true);
    setLink(value);
  };
  const disconnect = () => {
    active.current?.abort();
    active.current = null;
    sessions.delete(key);
    localStorage.removeItem(key);
    setLink(undefined);
    setConfirmed(false);
    setToken('');
    setFailure(undefined);
    setBusy(false);
  };
  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) setFailure((last) => (last?.chapter !== undefined ? undefined : last));
    };
    const sync = (e: StorageEvent) => {
      if (e.key !== key && e.key !== null) return;
      active.current?.abort();
      active.current = null;
      const current = saved(key);
      if (!sessionToken(key, current)) {
        sessions.delete(key);
        setToken('');
        setConfirmed(false);
      }
      setLink(current);
      setId(current ? String(current.media) : '');
      setFailure(undefined);
      setBusy(false);
    };
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    window.addEventListener('storage', sync);
    return () => {
      active.current?.abort();
      active.current = null;
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      window.removeEventListener('storage', sync);
    };
  }, [key]);
  const run = async (action: 'check' | 'enable' | 'send', retry = false) => {
    if (active.current || !token || (!online && action !== 'enable')) return;
    const task = new AbortController();
    active.current = task;
    setBusy(true);
    setFailure(undefined);
    let timeout: number | undefined;
    try {
      if (action === 'enable') {
        if (!link) return;
        const question = review
          ? _('Send progress to AniList automatically? Chapter {{chapter}} still needs review.', {
              chapter: target,
            })
          : target > link.progress
            ? _('Send chapter {{chapter}} and future progress to AniList automatically?', {
                chapter: target,
              })
            : _('Send future progress to AniList automatically?');
        if (
          (await appService?.ask(question)) &&
          !task.signal.aborted &&
          preview === latestPreview.current
        )
          remember({ ...link, auto: true });
        return;
      }
      if (action === 'send' && review) {
        const question = [
          unknown !== undefined &&
            _('Count “{{file}}” as chapter {{chapter}} on AniList?', {
              file: unknown,
              chapter: target,
            }),
          skip &&
            _('Skip “{{extra}}” and update AniList to chapter {{chapter}}?', {
              extra: skip.join(', '),
              chapter: target,
            }),
        ]
          .filter(Boolean)
          .join('\n');
        if (!(await appService?.ask(question)) || task.signal.aborted) return;
      }
      timeout = window.setTimeout(() => task.abort(), 15000);
      const found = await lookup(token, link?.media ?? Number(id), task.signal, link);
      if (task.signal.aborted) return;
      // A library sync can add an extra without changing the chapter number.
      // AniList has no conditional write. Another device can still advance between lookup and save.
      if (action === 'send' && target > found.progress && preview === latestPreview.current) {
        found.progress = await report(token, found, target, task.signal);
      }
      if (!task.signal.aborted) remember(found);
    } catch (error) {
      if (active.current !== task) return;
      if (error instanceof ProgressReset) {
        setFailure({
          message: _('AniList progress is lower than before. Disconnect to link again.'),
        });
      } else if (
        task.signal.aborted ||
        error instanceof AniListUnavailable ||
        error instanceof TypeError
      ) {
        setFailure({
          message: _('AniList is unavailable. Try again.'),
          chapter: target,
          retry: !retry,
        });
      } else {
        setFailure({ message: _('Check your token and current reading list.') });
      }
    } finally {
      clearTimeout(timeout);
      if (active.current === task) {
        active.current = null;
        setBusy(false);
      }
    }
  };
  const sendAutomatically = useEffectEvent((retry: boolean) => void run('send', retry));
  useEffect(() => {
    if (!confirmed || !link?.auto || !online || busy || review || target <= link.progress) return;
    if (!failure || (failure.chapter !== undefined && failure.chapter < target)) {
      sendAutomatically(false);
      return;
    }
    if (failure.retry) {
      // Recheck the list before retrying, in case only the response was lost.
      const timer = window.setTimeout(() => sendAutomatically(true), 3000);
      return () => clearTimeout(timer);
    }
    return;
  }, [confirmed, link, online, busy, review, target, failure]);
  return (
    <div className='shrink-0 last:-me-3'>
      <button
        type='button'
        className='btn btn-ghost btn-circle h-11 min-h-11 w-11 motion-reduce:transition-none'
        aria-label={_('Track Chapters')}
        title={failure?.message || _('Track Chapters')}
        onClick={() => setOpen(true)}
      >
        {failure || (review && link?.auto) ? (
          <MdOutlineSyncProblem className='size-6' aria-hidden />
        ) : (
          <MdOutlineSync className='size-6' aria-hidden />
        )}
      </button>
      {open && (
        <Dialog
          isOpen
          title='AniList'
          onClose={() => setOpen(false)}
          boxClassName='h-auto! max-h-[85%]! sm:w-[460px]!'
        >
          <div className='flex flex-col gap-3 px-2 pb-3'>
            <p className='wrap-anywhere'>
              <strong>{series}</strong>
              {edition && ' · ' + edition}
            </p>
            {(!link || !confirmed) && (
              <>
                <label>
                  {_('Manga ID')}
                  <input
                    className='input eink-bordered min-h-11 w-full'
                    type='number'
                    min='1'
                    value={id}
                    disabled={busy || !!link}
                    onChange={(e) => setId(e.target.value)}
                  />
                </label>
                <label>
                  {_('Access token for this session')}
                  <input
                    className='input eink-bordered min-h-11 w-full'
                    type='password'
                    autoComplete='off'
                    value={token}
                    disabled={busy}
                    onChange={(e) => setToken(e.target.value.trim())}
                  />
                </label>
                <button
                  className='btn btn-contrast min-h-11 disabled:opacity-50'
                  disabled={
                    !online || busy || !token || !Number.isSafeInteger(Number(id)) || Number(id) < 1
                  }
                  onClick={() => void run('check')}
                >
                  {_('Check reading list')}
                </button>
              </>
            )}
            {link && (
              <>
                <details className='group'>
                  <summary className='flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm focus-visible:outline-offset-4'>
                    <span className='min-w-0 wrap-anywhere'>
                      {link.title !== series && <strong>{link.title} · </strong>}
                      {_('{{chapters}} on AniList', {
                        chapters: _('{{count}} chapters', { count: link.progress }),
                      })}
                    </span>
                    <MdExpandMore className='size-5 shrink-0 group-open:rotate-180' aria-hidden />
                  </summary>
                  <p className='text-sm'>
                    {_(
                      'Only consecutive finished chapters count. Review extras before skipping them. Rereads never count twice.',
                    )}
                  </p>
                </details>
                <BoxedList>
                  <SettingsSwitchRow
                    label={_('Send progress automatically')}
                    checked={link.auto}
                    disabled={busy || !token || !confirmed}
                    onChange={() =>
                      link.auto ? remember({ ...link, auto: false }) : void run('enable')
                    }
                  />
                </BoxedList>
                {target > link.progress && (
                  <button
                    className='btn btn-contrast min-h-11 disabled:opacity-50'
                    disabled={!online || busy || !token || !confirmed}
                    onClick={() => void run('send')}
                  >
                    {review
                      ? _('Review chapter {{chapter}}', { chapter: target })
                      : _('Update to chapter {{chapter}}', { chapter: target })}
                  </button>
                )}
                <button className='btn btn-ghost min-h-11' onClick={disconnect}>
                  {_('Disconnect')}
                </button>
              </>
            )}
            <p role='status'>{!online ? _('Offline') : busy ? _('Checking…') : failure?.message}</p>
          </div>
        </Dialog>
      )}
    </div>
  );
}
