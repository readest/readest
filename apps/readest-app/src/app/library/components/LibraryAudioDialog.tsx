import { useCallback, useEffect, useState } from 'react';
import TTSChaptersView from '@/app/reader/components/tts/TTSChaptersView';
import { useTTSDownloads } from '@/app/reader/hooks/useTTSDownloads';
import Dialog from '@/components/Dialog';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { openLibraryAudio } from '@/services/tts/libraryAudio';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';

const BookChapters = ({ book }: { book: Book }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { user } = useAuth();
  const isEink = useSettingsStore((s) => s.settings.globalViewSettings.isEink);
  const [audio, setAudio] = useState<Awaited<ReturnType<typeof openLibraryAudio>> | null>(null);
  const [failed, setFailed] = useState(false);
  const getController = useCallback(() => audio?.controller ?? null, [audio]);
  // The manager keeps this controller attached while queued chapters finish.
  const downloads = useTTSDownloads(book.hash, getController, !!audio, false);

  useEffect(() => {
    if (!appService) return;
    setFailed(false);
    setAudio(null);
    let cancelled = false;
    const opening = openLibraryAudio(appService, book, !!user?.id);
    opening
      .then((result) => {
        if (!cancelled) setAudio(result);
      })
      .catch((error) => {
        console.warn('Failed to load offline audio', error);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      void opening.then(
        ({ release }) => release(),
        () => {},
      );
    };
  }, [appService, book, user?.id]);

  if (failed) return <p role='alert'>{_('TTS not available for this page')}</p>;
  if (!audio) return <p role='status'>{_('Loading...')}</p>;
  const { provider, voice } = audio.speaker;
  return (
    <>
      <p className='px-2 text-sm'>
        {_(provider)}
        {voice && ` · ${voice.literalName ? voice.name : _(voice.name)}`}
      </p>
      <TTSChaptersView downloads={downloads} activeSectionIndex={null} isEink={!!isEink} />
    </>
  );
};

const LibraryAudioDialog = ({ books, onClose }: { books: Book[]; onClose: () => void }) => {
  const _ = useTranslation();
  const [book, setBook] = useState(books[0]!);
  return (
    <Dialog
      isOpen
      title={_('Offline Audio')}
      onClose={onClose}
      boxClassName='[&_.dialog-header_button]:size-11!'
    >
      {books.length === 1 ? (
        <h2 className='px-2 font-semibold'>{book.title}</h2>
      ) : (
        <select
          aria-label={_('Book')}
          className='select settings-content eink-bordered mb-2 min-h-11 w-full [anchor-name:--settings-select] [anchor-scope:--settings-select]'
          value={book.hash}
          onChange={(event) => setBook(books[event.target.selectedIndex]!)}
        >
          {books.map((item) => (
            <option key={item.hash} value={item.hash} className='min-h-11'>
              {item.title}
            </option>
          ))}
        </select>
      )}
      <BookChapters key={book.hash} book={book} />
    </Dialog>
  );
};

export default LibraryAudioDialog;
