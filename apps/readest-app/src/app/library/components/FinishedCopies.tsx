import { MdOutlineDeleteSweep } from 'react-icons/md';
import { useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { receiptKey, verifyCloudCopy } from '@/services/comicCopies';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { useTransferStore } from '@/store/transferStore';
import type { Book } from '@/types/book';
import { formatBytes } from '@/utils/book';
import { isMetered } from '@/utils/network';
import { canRemoveFromDeviceOnly } from '../utils/libraryUtils';

function downloadedCopy(book: Book) {
  return (
    book.format === 'CBZ' &&
    !book.deletedAt &&
    !book.filePath &&
    !book.url &&
    book.readingStatus === 'finished' &&
    book.uploadedAt &&
    book.downloadedAt &&
    book.syncedAt &&
    book.syncedAt >= book.updatedAt &&
    canRemoveFromDeviceOnly(book) &&
    localStorage.getItem(receiptKey(book)) === JSON.stringify([book.downloadedAt, book.uploadedAt])
  );
}

type Copy = { book: Book; size: number };
export default function FinishedCopies({
  books,
  removeLocal,
}: {
  books: Book[];
  removeLocal: (book: Book, sync: boolean) => Promise<boolean>;
}) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [open, setOpen] = useState(false);
  // Closing the dialog stops the checks and removals still to come.
  const live = useRef(false);
  const [rows, setRows] = useState<Copy[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const candidates = books.filter(downloadedCopy);
  const close = () => {
    live.current = false;
    setOpen(false);
  };
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const chosen = rows.filter((row) => selected.includes(row.book.hash));
  const verify = async (book: Book) => {
    if (!navigator.onLine || isMetered() || !downloadedCopy(book)) return;
    const size = await appService?.getBookFileSize(book);
    if (!size || !(await verifyCloudCopy(book, size))) return;
    const current = useLibraryStore.getState().getBookByHash(book.hash);
    const transfers = useTransferStore.getState();
    if (
      !current ||
      current.updatedAt !== book.updatedAt ||
      !downloadedCopy(current) ||
      useReaderStore.getState().getViewsById(book.hash).length ||
      [...transfers.getActiveTransfers(), ...transfers.getPendingTransfers()].some(
        (t) => t.bookHash === book.hash,
      )
    )
      return;
    return { book: current, size };
  };
  const review = async () => {
    setSelected([]);
    setRows([]);
    setMessage('');
    setBusy(true);
    live.current = true;
    setOpen(true);
    const copies: Copy[] = [];
    for (const book of candidates) {
      if (!live.current) break;
      const copy = await verify(book).catch(() => undefined);
      if (copy) copies.push(copy);
    }
    setRows(copies);
    if (!copies.length) setMessage(_('No verified copies'));
    setBusy(false);
  };
  const remove = async () => {
    setBusy(true);
    let failed = false;
    for (const row of chosen) {
      if (!live.current) break;
      const copy = await verify(row.book).catch(() => undefined);
      if (!live.current) break;
      if (
        !copy ||
        copy.size !== row.size ||
        !(await removeLocal(copy.book, false).catch(() => false))
      ) {
        failed = true;
        continue;
      }
      localStorage.removeItem(receiptKey(copy.book));
    }
    setRows([]);
    setSelected([]);
    setBusy(false);
    if (failed) setMessage(_('Some copies could not be verified or removed.'));
    else close();
  };
  return (
    <>
      {candidates.length > 0 && (
        <button className='btn btn-ghost min-h-11' disabled={busy} onClick={review}>
          <MdOutlineDeleteSweep className='size-5 shrink-0' aria-hidden />
          {_('Review Finished Copies')}
        </button>
      )}
      {open && (
        <ModalPortal showOverlay={false}>
          <Dialog
            isOpen
            title={_('Remove from Device Only')}
            onClose={close}
            boxClassName='h-auto! max-h-[85%]! sm:w-[520px]!'
          >
            <div className='flex flex-col gap-3 px-2 pb-3'>
              <p>{_('Reading progress, notes and bookmarks stay in your library')}</p>
              {rows.map(({ book, size }) => (
                <div className='flex items-center gap-2' key={book.hash}>
                  <label className='flex min-h-11 grow items-center gap-2'>
                    <input
                      type='checkbox'
                      disabled={busy}
                      className='checkbox checkbox-sm'
                      checked={selected.includes(book.hash)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, book.hash]
                            : selected.filter((h) => h !== book.hash),
                        )
                      }
                    />
                    {book.title} · {formatBytes(size)}
                  </label>
                  <button
                    disabled={busy}
                    className='btn btn-ghost min-h-11'
                    onClick={() => {
                      localStorage.removeItem(receiptKey(book));
                      setRows(rows.filter((r) => r.book.hash !== book.hash));
                    }}
                  >
                    {_('Keep on Device')}
                  </button>
                </div>
              ))}
              <p role='status'>{busy ? _('Checking…') : message}</p>
              <div className='flex flex-wrap justify-end gap-2'>
                <button className='btn btn-ghost min-h-11' onClick={close}>
                  {_('Close')}
                </button>
                {!!chosen.length && (
                  <button disabled={busy} className='btn btn-error min-h-11' onClick={remove}>
                    {_('Remove')} · {formatBytes(chosen.reduce((sum, r) => sum + r.size, 0))}
                  </button>
                )}
              </div>
            </div>
          </Dialog>
        </ModalPortal>
      )}
    </>
  );
}
