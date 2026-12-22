import { MdOutlineFormatListBulleted } from 'react-icons/md';
import { useState } from 'react';
import Dialog from '@/components/Dialog';
import { useTranslation } from '@/hooks/useTranslation';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useReaderStore } from '@/store/readerStore';
import { comicSeries, seriesLabel } from '@/utils/book';
import type { Book } from '@/types/book';
import { withReadingStatus } from '../utils/libraryUtils';

function entry(book: Book, edition: string) {
  return {
    series: String(book.metadata?.series || ''),
    edition,
    volume: String(comicSeries(book)?.volume ?? ''),
    chapter: String(seriesLabel(book) ?? ''),
    title: book.title,
    hash: book.hash,
    finished: book.readingStatus === 'finished',
    page: !book.readingStatus || book.readingStatus === 'reading' ? (book.progress?.[0] ?? 0) : 0,
    total: book.progress?.[1] ?? book.pageCount ?? 0,
  };
}
type Entry = ReturnType<typeof entry>;
const valid = (r: Entry) =>
  r &&
  ['series', 'edition', 'volume', 'chapter', 'title', 'hash'].every(
    (k) => typeof r[k as keyof Entry] === 'string',
  ) &&
  typeof r.finished === 'boolean' &&
  Number.isSafeInteger(r.page) &&
  r.page >= 0 &&
  Number.isSafeInteger(r.total) &&
  r.total >= r.page;
const key = (r: Entry) => JSON.stringify([r.series, r.edition, r.volume, r.chapter]);
const label = (r: Entry) =>
  [r.series, r.edition, r.volume, r.chapter, r.title].filter(Boolean).join(' · ');
const untouched = (b: Book) =>
  !b.deletedAt &&
  !b.progress &&
  !b.readingStatus &&
  !b.readingStatusUpdatedAt &&
  !useReaderStore.getState().getViewsById(b.hash).length;

export default function ComicProgressImport({
  books,
  edition,
}: {
  books: Book[];
  edition: string;
}) {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<Entry[]>([]);
  const [matches, setMatches] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const local = books.map((b) => entry(b, edition));
  const byHash = new Map(books.map((book) => [book.hash, book]));
  const load = async (file: File) => {
    setRows([]);
    setMatches([]);
    setOffset(0);
    setMessage('');
    setBusy(true);
    try {
      if (file.size > 4 * 1024 * 1024) throw Error();
      const list = JSON.parse(await file.text());
      if (!Array.isArray(list) || !list.every(valid)) throw Error();
      const incoming: Entry[] = list.filter((r) => r.finished || r.page);
      const index = new Map<string, string>();
      for (const row of local) index.set(key(row), index.has(key(row)) ? '' : row.hash);
      setMatches(
        incoming.map(
          (row) =>
            (byHash.has(row.hash) && row.hash) ||
            (row.series && row.edition && row.chapter && row.finished && index.get(key(row))) ||
            '',
        ),
      );
      setRows(incoming);
      if (!incoming.length) setMessage(_('No reading progress'));
    } catch {
      setMessage(_('Invalid reading list'));
    } finally {
      setBusy(false);
    }
  };
  const counts = new Map<string, number>();
  for (const hash of matches) counts.set(hash, (counts.get(hash) ?? 0) + 1);

  const reason = (row: Entry, i: number) => {
    const target = byHash.get(matches[i] ?? '');
    if (!target) return _('Choose a chapter');
    if (counts.get(target.hash)! > 1) return _('Duplicate');
    if (!untouched(target)) return _('Keep current progress');
    if (!row.finished && (row.hash !== target.hash || row.total !== target.pageCount))
      return _('Different pages');
    return '';
  };
  const ready = rows.filter((row, i) => !reason(row, i)).length;
  const apply = async () => {
    if (!appService) return;
    setBusy(true);
    const changes: Book[] = [];
    try {
      const { getBookByHash, updateBooks } = useLibraryStore.getState();
      for (const [i, row] of rows.entries()) {
        if (reason(row, i)) continue;
        const b = getBookByHash(matches[i]!);
        if (!b || !untouched(b) || b.updatedAt !== byHash.get(b.hash)?.updatedAt) continue;
        if (row.finished) changes.push(withReadingStatus(b, 'finished'));
        else {
          const settings = useSettingsStore.getState().settings;
          const config = await appService.loadBookConfig(b, settings);
          if (config.location || config.progress || !untouched(b)) continue;
          const progress: [number, number] = [row.page, row.total];
          await appService.saveBookConfig(
            b,
            {
              ...config,
              progress,
              location: 'epubcfi(/6/' + row.page * 2 + '!)',
              updatedAt: Date.now(),
            },
            settings,
          );
          changes.push({ ...withReadingStatus(b, 'reading'), progress });
        }
      }
      if (changes.length) await updateBooks(envConfig, changes);
      setMessage(_('Imported') + ' · ' + changes.length);
      setRows([]);
      setMatches([]);
    } catch {
      setMessage(_('Failed to save'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        className='btn btn-ghost min-h-11'
        onClick={() => {
          setOpen(true);
          setMessage('');
          setRows([]);
          setMatches([]);
        }}
      >
        <MdOutlineFormatListBulleted className='size-5 shrink-0' aria-hidden />
        {_('Reading List')}
      </button>
      {open && (
        <Dialog
          isOpen
          onClose={() => setOpen(false)}
          dismissible={!busy}
          title={_('Reading List')}
          boxClassName='h-auto! max-h-[85%]! sm:w-[680px]!'
        >
          <div className='flex min-w-0 flex-col gap-3 px-2 pb-3'>
            <div className='flex flex-wrap gap-2'>
              <button
                className='btn btn-ghost min-h-11'
                disabled={busy}
                onClick={() =>
                  appService
                    ?.saveFile('chapters.json', JSON.stringify(local), {
                      mimeType: 'application/json',
                    })
                    .catch(() => setMessage(_('Failed to save')))
                }
              >
                {_('Export')}
              </button>
              <label className='btn btn-ghost relative min-h-11 focus-within:ring-2 focus-within:ring-base-content/15'>
                {_('Import')}
                <input
                  disabled={busy}
                  aria-label={_('Import')}
                  className='absolute inset-0 w-full cursor-pointer opacity-0'
                  type='file'
                  accept='.json'
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void load(file);
                  }}
                />
              </label>
            </div>
            {rows.length > 0 && (
              <strong>
                {local[0]?.series}
                {edition && ' · ' + edition}
              </strong>
            )}
            {rows.slice(offset, offset + 10).map((r, position) => {
              const i = position + offset;
              const target = byHash.get(matches[i] || '');
              return (
                <label
                  key={i}
                  className='border-base-300 eink:border-base-content grid min-w-0 items-center gap-2 border-t py-2 text-sm sm:grid-cols-2'
                >
                  <span className='break-words'>
                    {label(r)} · {r.finished ? _('Finished') : r.page + ' / ' + r.total}
                  </span>
                  <span className='select eink-bordered relative h-auto min-h-11 w-full min-w-0 whitespace-normal break-words py-2 pe-8 focus-within:ring-2 focus-within:ring-base-content/15'>
                    {target
                      ? [seriesLabel(target), target.title].filter(Boolean).join(' · ')
                      : _('Skip')}
                    <select
                      className='absolute inset-0 h-full w-full cursor-pointer opacity-0'
                      disabled={busy}
                      value={matches[i]}
                      onChange={(e) =>
                        setMatches(matches.map((h, j) => (j === i ? e.target.value : h)))
                      }
                    >
                      <option value=''>{_('Skip')}</option>
                      {local.map((b) => (
                        <option key={b.hash} value={b.hash}>
                          {[b.chapter, b.title, b.volume && _('Volume') + ' ' + b.volume]
                            .filter(Boolean)
                            .join(' · ')}
                        </option>
                      ))}
                    </select>
                  </span>
                  {reason(r, i) && <span>{reason(r, i)}</span>}
                </label>
              );
            })}
            {rows.length > 10 && (
              <div className='flex items-center justify-between'>
                <button
                  className='btn btn-ghost min-h-11'
                  disabled={!offset}
                  onClick={() => setOffset(offset - 10)}
                >
                  {_('Previous')}
                </button>
                {offset + 1} / {rows.length}
                <button
                  className='btn btn-ghost min-h-11'
                  disabled={offset + 10 >= rows.length}
                  onClick={() => setOffset(offset + 10)}
                >
                  {_('Next')}
                </button>
              </div>
            )}
            {rows.length > 0 && (
              <button
                className='btn btn-contrast min-h-11 disabled:opacity-50'
                disabled={busy || !ready}
                onClick={apply}
              >
                {_('Apply')} · {ready}
              </button>
            )}
            <span role='status'>{message}</span>
          </div>
        </Dialog>
      )}
    </>
  );
}
