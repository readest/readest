import { MdOutlineSync } from 'react-icons/md';
import { useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { BoxedList, SettingsSwitchRow } from '@/components/settings/primitives';
import { useTranslation } from '@/hooks/useTranslation';
import { finishedThrough, lookup, report, type Link } from '@/services/chapterTracker';
import type { Book } from '@/types/book';

const sessions = new Map<string, string>();
function saved(key: string): Link | undefined {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? undefined;
  } catch {
    return;
  }
}
export default function ChapterTracker({ books, edition }: { books: Book[]; edition: string }) {
  const _ = useTranslation();
  const key = 'comic-tracker:' + JSON.stringify([books[0]?.metadata?.series, edition]);
  const [link, setLink] = useState(() => saved(key));
  const [token, setToken] = useState(() => sessions.get(key) ?? '');
  const [id, setId] = useState(link ? String(link.media) : '');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const [confirmed, setConfirmed] = useState(() => sessions.has(key));
  const active = useRef<AbortController | null>(null);
  const target = link ? finishedThrough(books, link.progress) : 0;
  const remember = (value: Link) => {
    localStorage.setItem(key, JSON.stringify(value));
    sessions.set(key, token);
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
    setError('');
    setBusy(false);
  };
  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) setError('');
    };
    const sync = (e: StorageEvent) => {
      if (e.key !== key && e.key !== null) return;
      active.current?.abort();
      active.current = null;
      sessions.delete(key);
      setToken('');
      setConfirmed(false);
      const current = saved(key);
      setLink(current);
      setId(current ? String(current.media) : '');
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
  const send = async (check: boolean) => {
    if (active.current || !token || !online) return;
    const task = new AbortController();
    active.current = task;
    setBusy(true);
    setError('');
    const timeout = window.setTimeout(() => {
      task.abort();
      if (active.current === task) setError(_('Request timed out'));
    }, 15000);
    try {
      if (check) {
        const found = await lookup(token, Number(id), task.signal);
        if (task.signal.aborted) return;
        if (link && (link.viewer !== found.viewer || link.entry !== found.entry)) throw Error();
        setConfirmed(true);
        setLink(found);
      } else if (link && target > link.progress) {
        const progress = await report(token, link, target, task.signal);
        if (!task.signal.aborted) remember({ ...link, progress });
      }
    } catch {
      if (!task.signal.aborted) setError(_('Check your token and current reading list.'));
    } finally {
      clearTimeout(timeout);
      if (active.current === task) {
        active.current = null;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    if (confirmed && link?.auto && online && !busy && !error && target > link.progress)
      void send(false);
  });
  return (
    <>
      <button className='btn btn-ghost min-h-11' onClick={() => setOpen(true)}>
        <MdOutlineSync className='size-5 shrink-0' aria-hidden />
        {_('Track Chapters')}
        {error ? ' !' : ''}
      </button>
      {open && (
        <Dialog
          isOpen
          title='AniList'
          onClose={() => setOpen(false)}
          boxClassName='h-auto! max-h-[85%]! sm:w-[460px]!'
        >
          <div className='flex flex-col gap-3 px-2 pb-3'>
            <p>
              {books[0]?.metadata?.series}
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
                  onClick={() => void send(true)}
                >
                  {_('Check reading list')}
                </button>
              </>
            )}
            {link && (
              <>
                <strong>
                  {link.title} · {link.progress}
                </strong>
                <p>
                  {_('Finished through chapter')} {target}
                </p>
                <p>
                  {_('Only consecutive finished chapters count. Extras and rereads are skipped.')}
                </p>
                <BoxedList>
                  <SettingsSwitchRow
                    label={_('Automatically send chapter progress to AniList')}
                    checked={link.auto}
                    disabled={busy || !token || !confirmed}
                    onChange={() => remember({ ...link, auto: !link.auto })}
                  />
                </BoxedList>
                {target > link.progress && (
                  <button
                    className='btn btn-contrast min-h-11 disabled:opacity-50'
                    disabled={!online || busy || !token || !confirmed}
                    onClick={() => void send(false)}
                  >
                    {_('Send Chapter')} {target}
                  </button>
                )}
                <button className='btn btn-ghost min-h-11' onClick={disconnect}>
                  {_('Disconnect')}
                </button>
              </>
            )}
            <p role='status'>{!online ? _('Offline') : busy ? _('Checking…') : error}</p>
          </div>
        </Dialog>
      )}
    </>
  );
}
