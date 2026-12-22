import { useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { BookFileNotFoundError } from '@/services/errors';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import {
  COMIC_FOLDER_ID_PREFIX,
  folderPages,
  getComicPages,
  getPagePath,
  packComicFolder,
} from '@/utils/comicFolder';
import { eventDispatcher } from '@/utils/event';
import type { ClosableFile } from '@/utils/file';
import { partialMD5 } from '@/utils/md5';

interface ComicFolderProps {
  /** Hand the packed comic to the normal library import path; false keeps the dialog open. */
  onImport: (archive: File, isReconnect: boolean) => Promise<boolean>;
}

/** Imports a folder of images as one comic, or updates the comic it was imported as (#9245). */
export default function ComicFolder({ onImport }: ComicFolderProps) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [pages, setPages] = useState<File[]>([]);
  const [reconnectHash, setReconnectHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const folderName = pages[0]?.webkitRelativePath.split('/')[0] ?? '';
  const comics = isOpen
    ? useLibraryStore
        .getState()
        .library.filter(
          (book) =>
            !book.deletedAt &&
            book.format === 'CBZ' &&
            book.metadata?.identifier?.startsWith(COMIC_FOLDER_ID_PREFIX),
        )
    : [];

  useEffect(() => {
    const pickFolder = () => inputRef.current?.click();
    eventDispatcher.on('pick-comic-folder', pickFolder);
    return () => eventDispatcher.off('pick-comic-folder', pickFolder);
  }, []);

  const loadPagePaths = async (book: Book) => {
    const { DocumentLoader } = await import('@/libs/document');
    const { file } = await appService!.loadBookContent(book);
    try {
      const { book: bookDoc } = await new DocumentLoader(file).open();
      const paths = bookDoc.sections.map((section) => section.id);
      await bookDoc.destroy?.();
      return paths;
    } finally {
      await (file as ClosableFile).close?.();
    }
  };

  const importFolder = async () => {
    if (busy || !pages.length) return;
    setBusy(true);
    setError('');
    try {
      const comic = comics.find((book) => book.hash === reconnectHash);
      const archive = await packComicFolder(
        pages,
        comic ? comic.sourceTitle || comic.title : folderName,
        comic?.metadata?.identifier ?? COMIC_FOLDER_ID_PREFIX + crypto.randomUUID(),
      );
      // Unchanged pages make the same file, which needs no page map.
      if (comic && (await partialMD5(archive)) !== comic.hash) {
        const order = new Map(pages.map((page, index) => [getPagePath(page), index]));
        const moved = (await loadPagePaths(comic)).map((path) => order.get(path) ?? -1);
        if (moved.includes(-1)) {
          setError(_('Some original pages are missing. Choose the complete folder.'));
          return;
        }
        folderPages.set(archive, moved);
      }
      if (await onImport(archive, !!comic)) setIsOpen(false);
      else setError(_('Failed to import book.'));
    } catch (err) {
      console.error('Failed to import the image folder:', err);
      setError(
        err instanceof BookFileNotFoundError
          ? _('Download this comic before changing its pages.')
          : _('Failed to import book.'),
      );
    } finally {
      setBusy(false);
    }
  };

  // Escape, the backdrop and swipe-to-dismiss must not drop a running import.
  const close = () => {
    if (!busy) setIsOpen(false);
  };

  return (
    <>
      <input
        hidden
        type='file'
        ref={inputRef}
        multiple
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          const selected = getComicPages(Array.from(e.target.files ?? []));
          e.target.value = '';
          setPages(selected);
          setReconnectHash('');
          setError(selected.length ? '' : _('No supported images found.'));
          setIsOpen(true);
        }}
      />
      <Dialog
        isOpen={isOpen}
        onClose={close}
        title={_('From Image Folder')}
        // Size to content — same override as ImportPastedTextDialog.
        boxClassName='sm:w-[520px]! sm:max-w-[520px]! sm:h-auto! sm:max-h-[80vh]!'
      >
        <div className='flex flex-col gap-4 pb-6 pt-2'>
          {folderName && <p className='truncate text-sm font-medium'>{folderName}</p>}
          {pages.length > 0 && comics.length > 0 && (
            <select
              className='select eink-bordered border-base-200 w-full'
              aria-label={_('Reconnect Folder')}
              disabled={busy}
              value={reconnectHash}
              onChange={(e) => {
                setReconnectHash(e.target.value);
                setError('');
              }}
            >
              <option value=''>{_('New Comic')}</option>
              {comics.map((book) => (
                <option key={book.hash} value={book.hash}>
                  {_('Reconnect')} · {book.title}
                </option>
              ))}
            </select>
          )}
          {pages.length > 0 && (
            <ol className='max-h-[45dvh] list-inside list-decimal overflow-y-auto text-sm'>
              {pages.map((page) => (
                <li key={getPagePath(page)} className='truncate py-1' title={getPagePath(page)}>
                  <bdi>{getPagePath(page)}</bdi>
                </li>
              ))}
            </ol>
          )}
          {error && (
            <p className='text-error text-sm leading-relaxed' role='alert'>
              {error}
            </p>
          )}
          <div className='flex justify-end gap-2 pt-1'>
            <button
              type='button'
              className='btn btn-ghost btn-sm eink-bordered'
              onClick={close}
              disabled={busy}
            >
              {_('Cancel')}
            </button>
            <button
              type='button'
              className='btn btn-contrast btn-sm'
              onClick={() => void importFolder()}
              disabled={busy || !pages.length}
            >
              {busy && <span className='loading loading-spinner loading-xs' />}
              {_('Import')} · {pages.length}
            </button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
