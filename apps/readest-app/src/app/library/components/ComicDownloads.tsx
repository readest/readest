import { MdOutlineFileDownload } from 'react-icons/md';
import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '@/hooks/useTranslation';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { cloudCopy, receiptKey } from '@/services/comicCopies';
import { compareComicChapters, formatBytes } from '@/utils/book';
import { comicOffline } from '@/utils/comicSeries';
import { isMetered } from '@/utils/network';
import type { Book } from '@/types/book';

type Job = { hash: string; paused?: boolean; failed?: boolean };
type Queue = { jobs: Job[]; keep: number };
const read = (key: string): Queue => {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Array.isArray(saved?.jobs)) return saved;
  } catch {
    /* No saved queue. */
  }
  return { jobs: [], keep: 0 };
};
export type ComicDownload = (book: Book, options: { silent: boolean }) => Promise<boolean>;
const running = new Set<string>();

export default function ComicDownloads({
  books,
  edition,
  download,
}: {
  books: Book[];
  edition: string;
  download: ComicDownload;
}) {
  const _ = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const key = 'comic-offline:' + JSON.stringify([books[0]?.metadata?.series, edition]);
  const [queue, setQueue] = useState(() => read(key));
  const [count, setCount] = useState(queue.keep || 3);
  const [keep, setKeep] = useState(!!queue.keep);
  const [active, setActive] = useState('');
  const [open, setOpen] = useState(false);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [blocked, setBlocked] = useState('');
  const status = getBookshelfField('status')!;
  const unread = books
    .filter((b) => b.format === 'CBZ' && !b.deletedAt && status.read(b) === 'unread')
    .sort(compareComicChapters);
  const missing = (n: number) =>
    unread.slice(0, n).filter((b) => !comicOffline(b) && b.uploadedAt && !b.url && !b.filePath);
  const upcoming = missing(count);
  const jobs = queue.jobs;
  const save = (next: Queue) => {
    localStorage.setItem(key, JSON.stringify(next));
    setQueue(next);
  };
  const edit = (hash: string, patch: Partial<Job>) =>
    save({ ...queue, jobs: jobs.map((j) => (j.hash === hash ? { ...j, ...patch } : j)) });
  useEffect(() => {
    if (!open || !navigator.onLine || isMetered()) return;
    let stale = false;
    const load = async () => {
      for (const book of upcoming) {
        if (stale) break;
        const copy = await cloudCopy(book).catch(() => undefined);
        if (!stale && copy) setSizes((old) => ({ ...old, [book.hash]: copy.file_size }));
      }
    };
    void load();
    return () => {
      stale = true;
    };
    // Fetch sizes only when the chosen range changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, count, key]);
  useEffect(() => {
    const retry = () => setBlocked('');
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, []);
  useEffect(() => {
    if (active || blocked || running.has(key)) return;
    const eligible = missing(queue.keep);
    const extra = eligible.filter((b) => !jobs.some((j) => j.hash === b.hash));
    if (extra.length) {
      save({ ...queue, jobs: [...jobs, ...extra.map((b) => ({ hash: b.hash }))] });
      return;
    }
    const next = jobs.find((j) => !j.paused && !j.failed && books.some((b) => b.hash === j.hash));
    if (!next) return;
    const book = books.find((b) => b.hash === next.hash)!;
    if (
      !book.uploadedAt ||
      comicOffline(book) ||
      book.deletedAt ||
      book.url ||
      book.filePath ||
      status.read(book) !== 'unread'
    ) {
      save({ ...queue, jobs: jobs.filter((j) => j !== next) });
      return;
    }
    if (!navigator.onLine || isMetered()) {
      setBlocked(_('Waiting for Wi-Fi'));
      return;
    }
    let cancelled = false;
    const start = async () => {
      const bytes = sizes[book.hash] ?? (await cloudCopy(book).catch(() => undefined))?.file_size;
      const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
      if (cancelled || running.has(key)) return;
      if (
        estimate?.quota &&
        estimate.quota - (estimate.usage || 0) < (bytes ?? 0) + 64 * 1024 * 1024
      ) {
        setBlocked(_('Low storage'));
        return;
      }
      if (!navigator.onLine || isMetered()) {
        setBlocked(_('Waiting for Wi-Fi'));
        return;
      }
      running.add(key);
      setActive(book.hash);
      try {
        const ok = await download(book, { silent: true }).catch(() => false);
        const current = read(key);
        const done = ok && !!book.downloadedAt;
        if (done)
          localStorage.setItem(
            receiptKey(book),
            JSON.stringify([book.downloadedAt, book.uploadedAt]),
          );
        save({
          ...current,
          jobs: done
            ? current.jobs.filter((j) => j.hash !== book.hash)
            : current.jobs.map((j) => (j.hash === book.hash ? { ...j, failed: true } : j)),
        });
      } finally {
        running.delete(key);
        setActive('');
      }
    };
    void start();
    return () => {
      cancelled = true;
    };
  });
  if (!open && !jobs.length && !queue.keep && !missing(unread.length).length) return null;
  return (
    <>
      <button
        className='btn btn-ghost min-h-11'
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <MdOutlineFileDownload className='size-5 shrink-0' aria-hidden />
        {_('Keep Offline')}
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          aria-label={_('Keep Offline')}
          onClose={() => setOpen(false)}
          className='bg-base-100 text-base-content m-auto w-[min(95vw,31rem)] rounded-xl p-4 backdrop:bg-black/60'
        >
          <h2 className='font-semibold'>{books[0]?.metadata?.series}</h2>
          {edition && <p>{edition}</p>}
          <label className='my-2 flex items-center justify-between'>
            {_('Next unread chapters')}
            <select
              value={count}
              className='select min-h-11 w-auto'
              onChange={(e) => setCount(Number(e.target.value))}
            >
              {[1, 2, 3, 5, 10].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          {upcoming.map((b) => (
            <p className='flex justify-between gap-2 py-1' key={b.hash}>
              {b.title}
              <span>{sizes[b.hash] ? formatBytes(sizes[b.hash]!) : _('Unknown')}</span>
            </p>
          ))}
          <label className='flex min-h-11 items-center gap-2'>
            <input
              type='checkbox'
              className='checkbox checkbox-sm'
              checked={keep}
              onChange={(e) => setKeep(e.target.checked)}
            />
            {_('Replenish as I read')}
          </label>
          {jobs.map((job, i) => (
            <div
              key={job.hash}
              className='border-base-300 flex flex-wrap items-center gap-2 border-t py-1'
            >
              <span className='grow'>{books.find((b) => b.hash === job.hash)?.title}</span>
              {active === job.hash ? (
                _('Downloading...')
              ) : (
                <>
                  {i > 0 && (
                    <button
                      className='btn btn-ghost min-h-11'
                      onClick={() => {
                        const order = jobs.slice();
                        order.splice(i, 1);
                        order.splice(i - 1, 0, job);
                        save({ ...queue, jobs: order });
                      }}
                    >
                      {_('Move Up')}
                    </button>
                  )}
                  <button
                    className='btn min-h-11'
                    onClick={() =>
                      edit(job.hash, { failed: false, paused: !job.failed && !job.paused })
                    }
                  >
                    {job.failed ? _('Retry') : job.paused ? _('Resume') : _('Pause')}
                  </button>
                </>
              )}
            </div>
          ))}
          {blocked && (
            <p role='status'>
              {blocked}{' '}
              <button className='btn min-h-11' onClick={() => setBlocked('')}>
                {_('Retry')}
              </button>
            </p>
          )}
          <div className='flex justify-end gap-2 pt-2'>
            <button className='btn btn-ghost min-h-11' onClick={() => dialog.current?.close()}>
              {_('Close')}
            </button>
            <button
              className='btn btn-primary min-h-11'
              onClick={() =>
                save({
                  keep: keep ? count : 0,
                  jobs: [
                    ...jobs,
                    ...upcoming
                      .filter((b) => !jobs.some((j) => j.hash === b.hash))
                      .map((b) => ({ hash: b.hash })),
                  ],
                })
              }
            >
              {_('Save')}
            </button>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
