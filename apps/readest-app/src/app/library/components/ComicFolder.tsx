import { useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { BoxedList, SettingsRow, SettingsSelect } from '@/components/settings/primitives';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { BookFileNotFoundError } from '@/services/errors';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import {
  COMIC_FOLDER_ID_PREFIX,
  type FolderFile,
  folderPages,
  getComicPages,
  packComicFolder,
} from '@/utils/comicFolder';
import { eventDispatcher } from '@/utils/event';
import type { ClosableFile } from '@/utils/file';
import { partialMD5 } from '@/utils/md5';
import { getBaseFilename, getPathFilename, joinScannedPath } from '@/utils/path';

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
  const [folderName, setFolderName] = useState('');
  const [pages, setPages] = useState<FolderFile[]>([]);
  const [reconnectHash, setReconnectHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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

  const showFolder = (name: string, files: FolderFile[]) => {
    const selected = getComicPages(files);
    setFolderName(selected.length ? name : '');
    setPages(selected);
    setReconnectHash('');
    setError(selected.length ? '' : _('No supported images found.'));
    setIsOpen(true);
  };

  const pickFolder = async () => {
    if (!appService?.isDesktopApp) {
      inputRef.current?.click();
      return;
    }
    // For the input, Chromium asks to "upload" the files to the site, which reads as
    // if they leave the device.
    const folder = await appService.selectDirectory('read');
    if (!folder) return;
    try {
      const files = await appService.readDirectory(folder, 'None');
      showFolder(
        getPathFilename(folder.replace(/[\\/]+$/, '')),
        files.map(({ path }) => ({
          // Outside Windows, a backslash is part of a name.
          path: folder.startsWith('/') ? path : path.replace(/\\/g, '/'),
          open: () => appService.openFile(joinScannedPath(folder, path), 'None'),
        })),
      );
    } catch (err) {
      console.error('Failed to read the image folder:', err);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _(
          "Couldn't read this folder. Please pick the folder again, or choose a different location.",
        ),
      });
    }
  };

  useEffect(() => {
    eventDispatcher.on('pick-comic-folder', pickFolder);
    return () => eventDispatcher.off('pick-comic-folder', pickFolder);
  });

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
        // The name it was first packed under. Titles get edited, and file sync renames
        // the source, but the same pages must make the same file.
        comic?.originalFilename ? getBaseFilename(comic.originalFilename) : folderName,
        comic?.metadata?.identifier ?? COMIC_FOLDER_ID_PREFIX + crypto.randomUUID(),
      );
      if (comic) {
        let moved: number[] = [];
        // Unchanged pages make the same file, which needs no page map.
        if ((await partialMD5(archive)) !== comic.hash) {
          const order = new Map(pages.map((page, index) => [page.path, index]));
          moved = (await loadPagePaths(comic)).map((path) => order.get(path) ?? -1);
          if (moved.includes(-1)) {
            setError(_('Some original pages are missing. Choose the complete folder.'));
            return;
          }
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
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          // Cancelling Chromium's upload question gives an empty list.
          if (!files.length) return;
          showFolder(
            files[0]!.webkitRelativePath.split('/')[0]!,
            files.map((file) => ({
              path: file.webkitRelativePath.split('/').slice(1).join('/'),
              open: () => file,
            })),
          );
        }}
      />
      <Dialog
        isOpen={isOpen}
        onClose={close}
        // Escape and Back keep the first onClose, but read the latest of this one.
        onBack={close}
        title={_('From Image Folder')}
        // Size to content — same override as ImportPastedTextDialog.
        boxClassName='sm:w-[520px]! sm:max-w-[520px]! sm:h-auto! sm:max-h-[80vh]!'
      >
        <div className='flex flex-col gap-4 pb-6 pt-2'>
          {folderName && (
            <p
              dir='auto'
              className='truncate text-sm font-medium [text-align:-webkit-match-parent] [text-align:match-parent]'
            >
              {folderName}
            </p>
          )}
          {pages.length > 0 && comics.length > 0 && (
            <BoxedList>
              <SettingsRow label={_('Reconnect Folder')}>
                <SettingsSelect
                  ariaLabel={_('Reconnect Folder')}
                  disabled={busy}
                  value={reconnectHash}
                  onChange={(e) => {
                    setReconnectHash(e.target.value);
                    setError('');
                  }}
                  options={[
                    { value: '', label: _('New Comic') },
                    ...comics.map((book) => ({ value: book.hash, label: book.title })),
                  ]}
                />
              </SettingsRow>
            </BoxedList>
          )}
          {pages.length > 0 && (
            <ol className='max-h-[45dvh] list-inside list-decimal overflow-y-auto text-sm'>
              {pages.map((page) => (
                <li key={page.path} className='py-1' title={page.path}>
                  {/* Cut in its own box, so a name ends in the ellipsis in either direction. */}
                  <bdi className='inline-block max-w-[calc(100%-2.5rem)] truncate align-bottom'>
                    {page.path}
                  </bdi>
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
