import { useMemo } from 'react';
import { MdChevronRight } from 'react-icons/md';
import DownloadBadge, { queueRowText } from '@/app/reader/components/tts/DownloadBadge';
import Dialog from '@/components/Dialog';
import { useTranslation } from '@/hooks/useTranslation';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { type TTSDownloadItem, useTTSDownloadStore } from '@/store/ttsDownloadStore';
import type { Book } from '@/types/book';

// Every book's queued, running and failed chapters, wherever they were queued.
const AudioDownloadsDialog = ({
  onClose,
  onOpenBook,
}: {
  onClose: () => void;
  // Opens a book's whole chapter list, when the library can download it.
  onOpenBook?: (book: Book) => void;
}) => {
  const _ = useTranslation();
  const items = useTTSDownloadStore((s) => s.items);
  const library = useLibraryStore((s) => s.library);
  const isEink = !!useSettingsStore((s) => s.settings.globalViewSettings.isEink);

  const books = useMemo(() => {
    const byBook = new Map<string, TTSDownloadItem[]>();
    const queue = Object.values(items).sort(
      (a, b) => a.priority - b.priority || a.createdAt - b.createdAt,
    );
    for (const item of queue)
      byBook.set(item.bookHash, [...(byBook.get(item.bookHash) ?? []), item]);
    return [...byBook].map(([hash, rows]) => ({
      hash,
      rows,
      book: library.find((book) => book.hash === hash),
    }));
  }, [items, library]);

  return (
    <Dialog isOpen title={_('Audio Downloads')} onClose={onClose}>
      {books.length === 0 && (
        <p className='text-base-content/60 py-8 text-center text-sm'>{_('No downloads')}</p>
      )}
      {books.map(({ hash, rows, book }) => (
        <section key={hash} className='pb-4'>
          <button
            type='button'
            disabled={!book || !onOpenBook}
            onClick={() => book && onOpenBook?.(book)}
            className='flex min-h-11 w-full items-center gap-2 px-2 text-start'
          >
            <span
              dir='auto'
              className='min-w-0 flex-1 truncate font-semibold [text-align:-webkit-match-parent] [text-align:match-parent]'
            >
              {book?.title ?? _('Unknown')}
            </span>
            {book && onOpenBook && <MdChevronRight className='shrink-0 rtl:-scale-x-100' />}
          </button>
          {rows.map((item) => (
            <div key={item.id} className='flex w-full items-center gap-3 rounded-lg px-2 py-2'>
              <div className='flex min-w-0 flex-1 flex-col'>
                <span
                  dir='auto'
                  className='truncate text-base sm:text-sm [text-align:-webkit-match-parent] [text-align:match-parent]'
                >
                  {item.label}
                </span>
                <span className='text-base-content/60 line-clamp-1 text-xs tabular-nums'>
                  {queueRowText(_, item)}
                </span>
              </div>
              <DownloadBadge
                status='none'
                active={item.status === 'in_progress'}
                queued={item.status === 'pending'}
                failed={item.status === 'failed'}
                progress={item.total > 0 ? item.done / item.total : 0}
                isEink={isEink}
                chapterLabel={item.label}
                onDownload={() =>
                  ttsDownloadManager.queueChapter(item.bookHash, {
                    key: item.chapterKey,
                    label: item.label,
                    depth: 0,
                    startSection: item.startSection,
                    endSection: item.endSection,
                  })
                }
                onCancel={() => ttsDownloadManager.cancelItem(item.id)}
              />
            </div>
          ))}
        </section>
      ))}
    </Dialog>
  );
};

export default AudioDownloadsDialog;
