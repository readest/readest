import { useEffect, useState } from 'react';
import Dialog from '@/components/Dialog';
import { BoxedList, NavigationRow } from '@/components/settings/primitives';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { isTauriAppPlatform } from '@/services/environment';
import {
  GrimmoryClient,
  GrimmoryRequestError,
  grimmoryAccountKey,
  grimmoryConnection,
} from '@/services/grimmory/GrimmoryClient';
import { GrimmorySyncStore } from '@/services/grimmory/GrimmorySyncStore';
import { type GrimmoryUploadTarget, uploadBookToGrimmory } from '@/services/grimmory/upload';
import { createAppLocalStore } from '@/services/sync/file/appLocalStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { getLocalBookFilename } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { RemoteFile } from '@/utils/file';
import { uniqueId } from '@/utils/misc';

interface GrimmoryUploadDialogProps {
  bookKey: string;
  onClose: () => void;
}

interface UploadChoice extends GrimmoryUploadTarget {
  library: string;
  /** Set where the library has more folders than one. */
  folder?: string;
}

/** Uploads the open book to Grimmory. Asks where to only if there is a choice. */
const GrimmoryUploadDialog = ({ bookKey, onClose }: GrimmoryUploadDialogProps) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const [choices, setChoices] = useState<UploadChoice[]>([]);

  const toast = (type: string, message: string) =>
    void eventDispatcher.dispatch('toast', { type, message, timeout: 8000 });

  const upload = async ({ libraryId, pathId, isWatched }: GrimmoryUploadTarget) => {
    onClose();
    const { book, file } = useBookDataStore.getState().getBookData(bookKey) ?? {};
    const connection = grimmoryConnection(settings.grimmory);
    if (!book || !file || !connection || !appService) return;
    const { title } = book;
    toast('info', _('Uploading book…'));
    let copy: string | undefined;
    try {
      let source: Blob | string = file;
      if (isTauriAppPlatform()) {
        // The apps stream the file from disk: a book can be too large for memory. One that
        // is read from another app or server is copied there first.
        const store = createAppLocalStore({ appService, settings, envConfig });
        const local = await store.resolveLocalBookPath(book);
        if (local) {
          source = local.path;
        } else {
          copy = `grimmory_upload_${uniqueId()}`;
          await appService.writeFile(copy, 'Cache', file);
          source = await appService.resolveFilePath(copy, 'Cache');
        }
      } else if (file instanceof RemoteFile) {
        // It holds nothing itself, and would go out empty.
        source = new Blob([await file.arrayBuffer()]);
      }
      const isAdded = await uploadBookToGrimmory({
        client: new GrimmoryClient(connection),
        store: new GrimmorySyncStore(appService),
        account: grimmoryAccountKey(connection),
        book: { hash: book.hash, fileSize: file.size, titles: [title, book.sourceTitle] },
        file: { name: getLocalBookFilename(book).split('/').pop()!, source },
        target: { libraryId, pathId, isWatched },
      });
      if (isAdded) {
        toast('success', _('Book uploaded: {{title}}', { title }));
        void eventDispatcher.dispatch('sync-book-progress', { bookKey });
      } else {
        toast(
          'info',
          _('Book uploaded. It will sync after the next scan of this Grimmory library.'),
        );
      }
    } catch (error) {
      console.warn('[Grimmory] upload failed', error);
      const isForbidden = error instanceof GrimmoryRequestError && error.status === 403;
      const reason = error instanceof Error ? error.message : String(error);
      toast(
        'error',
        isForbidden
          ? _('Your Grimmory account is not allowed to upload books.')
          : `${_('Failed to upload book: {{title}}', { title })}\n${reason}`,
      );
    } finally {
      if (copy) await appService.deleteFile(copy, 'Cache').catch(() => {});
    }
  };

  const loadChoices = async () => {
    try {
      const libraries = await new GrimmoryClient(
        grimmoryConnection(settings.grimmory)!,
      ).getLibraries();
      const found = libraries.flatMap(({ id, name, watch, paths }) =>
        paths.map((path) => ({
          libraryId: id,
          pathId: path.id,
          isWatched: watch,
          library: name,
          folder: paths.length > 1 ? path.path : undefined,
        })),
      );
      if (found.length > 1) return setChoices(found);
      if (found[0]) return void upload(found[0]);
      toast('error', _('No book libraries found on this server.'));
    } catch (error) {
      console.warn('[Grimmory] loading the libraries failed', error);
      toast('error', _('Failed to load libraries from the server.'));
    }
    onClose();
  };

  useEffect(() => {
    void loadChoices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!choices.length) return null;
  return (
    <Dialog
      isOpen
      title={_('Upload to Grimmory')}
      onClose={onClose}
      boxClassName='sm:h-auto sm:max-h-[80%] sm:min-w-[420px] sm:max-w-[480px]'
      contentClassName='px-6!'
    >
      <BoxedList title={_('Library')} className='pb-6 pt-2'>
        {choices.map(({ library, folder, ...target }) => (
          <NavigationRow
            key={target.pathId}
            title={library}
            status={folder}
            onClick={() => void upload(target)}
          />
        ))}
      </BoxedList>
    </Dialog>
  );
};

export default GrimmoryUploadDialog;
