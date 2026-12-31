import clsx from 'clsx';
import { useState } from 'react';
import { MdCheckCircle, MdCheckCircleOutline, MdOutlineOfflinePin } from 'react-icons/md';
import {
  LiaCloudUploadAltSolid,
  LiaCloudDownloadAltSolid,
  LiaHeadphonesSolid,
  LiaInfoCircleSolid,
  LiaSyncAltSolid,
} from 'react-icons/lia';

import { Book } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useRouter } from 'next/navigation';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { LibraryCoverFitType, LibraryViewModeType } from '@/types/settings';
import { navigateToLogin } from '@/utils/nav';
import { isReadestCloudStorageActive } from '@/services/sync/cloudSyncProvider';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { isBookOrbitSyncedBook } from '@/services/bookorbit/librarySync';
import { isShelfEntryHash } from '@/services/opds/types';
import { isAbsEbook, isAudiobook } from '@/utils/audiobook';
import { formatAuthors, formatDescription, formatSeries, printedNumber } from '@/utils/book';
import { splitDuration } from '@/utils/time';
import { INDETERMINATE_PROGRESS } from '@/utils/transfer';
import { getBookTags, showsReadingProgress } from '../utils/libraryUtils';
import ReadingProgress from './ReadingProgress';
import BookCover from '@/components/BookCover';

interface BookItemProps {
  book: Book;
  mode: LibraryViewModeType;
  /** Fills the column width at the cover's own proportions, whatever the cover fit. */
  masonry?: boolean;
  coverFit: LibraryCoverFitType;
  skeuomorphicCovers?: boolean;
  coverOnly?: boolean;
  isSelectMode: boolean;
  bookSelected: boolean;
  /** Tapped and on its way to the reader (e-ink mode only, see useBookTap). */
  opening?: boolean;
  transferProgress: number | null;
  handleBookUpload: (book: Book) => void;
  handleBookDownload: (book: Book, options?: { redownload?: boolean; queued?: boolean }) => void;
  showBookDetailsModal: (book: Book) => void;
  showTimeRemaining: boolean;
  /** Badged on the cover inside a series group, where the breadcrumb names the series. */
  seriesIndex?: number | string;
  /** Shown under the title when the shelf shows page counts. */
  pageCount?: number;
}

const BookItem: React.FC<BookItemProps> = ({
  book,
  mode,
  masonry = false,
  coverFit,
  skeuomorphicCovers,
  coverOnly = false,
  isSelectMode,
  bookSelected,
  opening = false,
  transferProgress,
  handleBookUpload,
  handleBookDownload,
  showBookDetailsModal,
  showTimeRemaining,
  seriesIndex,
  pageCount,
}) => {
  const _ = useTranslation();
  const router = useRouter();
  const { user } = useAuth();
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const showSpine = skeuomorphicCovers ?? settings.librarySkeuomorphicCovers;
  const iconSize15 = useResponsiveSize(15);

  // Reset during render, not in an effect: a cached cover reports its size
  // before a mount effect runs, and the effect would then drop it, leaving the
  // fit cover in a full-height cell with the spine and selection wash spilling
  // past the image (a carousel remounts covers as they scroll back into view).
  const [coverAspect, setCoverAspect] = useState<number | null>(null);
  const coverKey = `${book.hash}|${book.metadata?.coverImageUrl}|${book.coverImageUrl}`;
  const [prevCoverKey, setPrevCoverKey] = useState(coverKey);
  if (coverKey !== prevCoverKey) {
    setPrevCoverKey(coverKey);
    setCoverAspect(null);
  }

  const CELL_ASPECT_RATIO = 28 / 41;
  const fitCoverInGrid = mode === 'grid' && (coverFit === 'fit' || masonry) && coverAspect !== null;
  // Grid (Fit) keeps a fixed cell whatever the cover, with the cover's box in its
  // bottom-start corner. Rows that changed height as their covers loaded moved the
  // shelf under the finger (#8485). A masonry tile grows with its cover instead.
  const fitInCell = mode === 'grid' && coverFit === 'fit' && !masonry;
  const bookitemMainStyle = fitCoverInGrid ? { aspectRatio: coverAspect! } : undefined;

  const seriesText = formatSeries(
    book.metadata?.series,
    book.metadata?.seriesIndex,
    printedNumber(book),
  );
  // Synced rows may carry untrimmed or duplicate tags; show each tag once.
  const tags = getBookTags(book);

  // One condition drives both the cover overlay and the hiding of the row's
  // transfer buttons, so the cover can never end up showing neither. The
  // entry is removed once the transfer settles, including at 100%.
  const isTransferring = transferProgress !== null;
  const isIndeterminate = transferProgress === INDETERMINATE_PROGRESS;
  // Progress is rendered as a cover overlay, so the cloud action hides while a
  // transfer is active: same condition as the overlay, so a book can never show
  // neither. A feed book has no file to move either way, so it never gets a
  // cloud action, which would only queue a transfer that fails (#5307). Same
  // for an ABS book: it streams from the server and never has
  // uploadedAt/downloadedAt set, so without this check the action would render
  // forever and Upload would always fail.
  const isCloudOnly = isBookOrbitSyncedBook(book) || !!book.uploadedAt;
  const hasUpdate = !!book.downloadedAt && !!book.metadata?.bookOrbitUpdate;
  const hasCloudAction =
    !isTransferring &&
    !isFeedBook(book) &&
    !isAudiobook(book) &&
    (isBookOrbitSyncedBook(book)
      ? !book.downloadedAt || hasUpdate
      : (!book.uploadedAt && isReadestCloudStorageActive(settings)) ||
        (!!book.uploadedAt && !book.downloadedAt));
  const cloudAction = hasUpdate
    ? { label: _('Update Book'), state: _('Update Available'), Icon: LiaSyncAltSolid }
    : isCloudOnly
      ? { label: _('Download Book'), state: _('Only in the cloud'), Icon: LiaCloudDownloadAltSolid }
      : { label: _('Upload Book'), state: _('Only on this device'), Icon: LiaCloudUploadAltSolid };

  const handleCloudAction = () => {
    // Neither comes from Readest Cloud, which takes an account.
    if (isBookOrbitSyncedBook(book) || isShelfEntryHash(book.hash)) {
      handleBookDownload(book, { queued: false });
      return;
    }
    if (!user) {
      navigateToLogin(router);
      return;
    }
    if (!book.uploadedAt) {
      handleBookUpload(book);
    } else if (!book.downloadedAt) {
      handleBookDownload(book, { queued: true });
    }
  };

  // ABS books track progress in seconds, not pages, so the row shows a
  // duration/remaining-time label instead of ReadingProgress's page percent:
  // total length when unplayed, remaining time once started (mirrors the
  // scrubber's "-remaining" convention).
  const isAbsBook = isAudiobook(book);
  const isPodcastShow = book.absMediaType === 'podcast';
  const absDuration = book.duration ?? 0;
  const absCurrentTime = book.progress?.[0] ?? 0;
  // Units rather than a bare clock: `formatCompactTime` renders 7h55m and
  // 7m55s both as "7:55", which reads fine as a live countdown in the mini
  // player but not on a shelf where a 10-hour book sits beside a 35-second
  // one. Here there is room to say which is which.
  const formatLength = (seconds: number): string => {
    const { hours, minutes, seconds: secs } = splitDuration(seconds);
    if (hours > 0) return _('{{hours}}h {{minutes}}m', { hours, minutes });
    if (minutes > 0) return _('{{minutes}}m', { minutes });
    return _('{{seconds}}s', { seconds: secs });
  };
  const absTimeLabel =
    absCurrentTime > 0
      ? `-${formatLength(Math.max(absDuration - absCurrentTime, 0))}`
      : formatLength(absDuration);
  // A podcast show has no total duration or resume position of its own (those
  // live per-episode, a later task), so the row badges its episode count
  // instead of the duration/remaining-time label audiobooks get.
  const episodeCountLabel = _('{{count}} episodes', { count: book.episodeCount ?? 0 });

  return (
    <div
      role='none'
      className={clsx(
        'book-item flex',
        mode === 'grid' && 'h-full flex-col justify-end',
        // On a phone a card's text takes one or two lines, with or without the
        // row under it. Cards start at the top of their grid row, so covers stay
        // level and a one-line title reserves no empty second line.
        mode === 'grid' && 'max-sm:justify-start',
        mode === 'list' && 'min-h-28 flex-row gap-4',
        mode === 'list' ? 'library-list-item' : 'library-grid-item',
        appService?.hasContextMenu ? 'cursor-pointer' : '',
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {/* The fixed cell in Grid (Fit); no box of its own elsewhere. */}
      <div className={fitInCell ? 'relative aspect-28/41' : 'contents'}>
        <div
          title={coverOnly ? book.title : undefined}
          className={clsx(
            'bookitem-main flex justify-center overflow-hidden rounded-sm',
            fitInCell ? 'absolute bottom-0 start-0' : 'relative',
            !fitCoverInGrid && 'aspect-28/41',
            fitInCell && (fitCoverInGrid && coverAspect! < CELL_ASPECT_RATIO ? 'h-full' : 'w-full'),
            coverFit === 'crop' && 'shadow-md',
            mode === 'grid' && 'items-end',
            mode === 'list' && 'w-20 shrink-0 items-center',
          )}
          style={bookitemMainStyle}
        >
          <BookCover
            mode={mode}
            book={book}
            coverFit={coverFit}
            showSpine={showSpine}
            imageClassName={clsx(
              'shadow-md',
              showSpine ? 'rounded-none' : 'rounded-sm',
              // Its box has its shape: a small cover grows to fill it.
              fitCoverInGrid && 'min-h-full',
            )}
            onAspectRatioChange={setCoverAspect}
          />
          {isTransferring && (
            // E-ink cannot render a translucent wash — it dithers over the cover
            // art — and has no shadows. A solid panel over the whole cover left
            // it empty until the book had downloaded, so there the cover stays
            // in view and only the progress sits on a small solid chip with a
            // 1px base-content border. Elsewhere the chip makes no box at all.
            <div
              className='absolute inset-0 flex items-center justify-center bg-black/40 eink:bg-transparent'
              role='progressbar'
              aria-label={_('Downloading {{title}}', { title: book.title })}
              aria-valuenow={isIndeterminate ? undefined : Math.round(transferProgress)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span className='eink-bordered contents eink:flex eink:rounded-sm eink:px-2 eink:py-1'>
                {isIndeterminate ? (
                  <span className='loading loading-spinner loading-sm text-white eink:text-base-content' />
                ) : (
                  <span className='eink:text-base-content text-sm font-semibold text-white not-eink:drop-shadow-xs'>
                    {Math.round(transferProgress)}%
                  </span>
                )}
              </span>
            </div>
          )}
          {mode === 'grid' &&
            !coverOnly &&
            !isSelectMode &&
            !opening &&
            hasCloudAction &&
            !isAbsEbook(book) && (
              // On a phone the grid shows the cloud state as a badge on the cover
              // instead of a button under the title. The button around it is the
              // 44px target: it sits inside the cover, whose clip would cut a
              // touch-target grown from the badge, and leaves half of a narrow
              // cover to open the book. An Audiobookshelf ebook streams from its
              // server, so it is never only on this device.
              <button
                aria-label={cloudAction.label}
                title={cloudAction.state}
                className='absolute bottom-0 end-0 flex size-11 max-w-1/2 items-end justify-end p-1 sm:hidden'
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleCloudAction}
              >
                <span className='book-cloud-badge eink-bordered bg-base-100/90 text-base-content flex size-5 shrink-0 items-center justify-center rounded-full shadow-sm'>
                  <cloudAction.Icon className='size-3.5' />
                </span>
              </button>
            )}
          {seriesIndex !== undefined && (
            <span className='eink-bordered bg-base-100/90 text-base-content absolute end-1 top-1 max-w-[90%] truncate rounded-sm px-1 text-[10px] font-semibold leading-4 shadow-sm'>
              #{seriesIndex}
            </span>
          )}
          {bookSelected && (
            <div className='absolute inset-0 bg-black opacity-30 transition-opacity duration-300'></div>
          )}
          {isSelectMode && (
            <div className='absolute bottom-1 end-1'>
              {bookSelected ? (
                <MdCheckCircle className='fill-blue-500' />
              ) : (
                <MdCheckCircleOutline className='fill-gray-300 drop-shadow-xs' />
              )}
            </div>
          )}
          {opening && (
            <span className='eink-inverted absolute inset-x-0 bottom-0 truncate px-0.5 text-center text-xs font-semibold leading-5'>
              {_('Opening')}
            </span>
          )}
        </div>
      </div>
      {!coverOnly && (
        <div
          className={clsx(
            'flex w-full flex-col p-0',
            mode === 'grid' && 'pt-2',
            // min-w-0 keeps long text from widening the row, so the row needs no
            // clip that would cut the 44px targets of its last icons.
            mode === 'list' && 'min-w-0 gap-1 py-0',
          )}
        >
          <div className={clsx('min-w-0 flex-1', mode === 'list' && 'flex flex-col gap-1')}>
            {/* A title takes its own direction, so an English title in an RTL UI
                (or an Arabic one in an LTR UI) is cut at its end, not its start.
                match-parent keeps it aligned with the UI: Blink and WebKit take the
                -webkit- keyword, Gecko the plain one. A phone grid gives the title
                two lines; Blink clips the ellipsis of a clamped line set against its
                own direction, so there the box shrinks to the title and sits at the
                UI's start, and the text keeps its own start. */}
            <h4
              title={book.title}
              dir='auto'
              className={clsx(
                'overflow-hidden text-ellipsis font-semibold [text-align:-webkit-match-parent] [text-align:match-parent]',
                mode === 'grid' && 'block whitespace-nowrap text-xs',
                mode === 'grid' &&
                  'max-sm:line-clamp-2 max-sm:w-fit max-sm:max-w-full max-sm:whitespace-normal max-sm:[overflow-wrap:anywhere] max-sm:[text-align:start]',
                mode === 'list' && 'text-base max-sm:[overflow-wrap:anywhere] sm:line-clamp-1',
              )}
            >
              {book.title}
            </h4>
            {mode === 'list' && (
              <p className='text-neutral-content line-clamp-1 text-sm'>
                {formatAuthors(book.author, book.primaryLanguage) || ''}
              </p>
            )}
          </div>
          {mode === 'list' && seriesText && (
            <p className='text-neutral-content line-clamp-1 text-sm'>{seriesText}</p>
          )}
          {mode === 'list' && (
            <h4 className='text-neutral-content line-clamp-1 text-sm'>
              {formatDescription(book.metadata?.description)}
            </h4>
          )}
          <div
            className={clsx(
              'flex items-center',
              book.progress || book.readingStatus || isAbsBook || pageCount
                ? 'justify-between'
                : 'justify-end',
              // On a phone the grid row has no buttons, so it shows only when it
              // has something to say.
              mode === 'grid' &&
                !(
                  isAbsBook ||
                  book.hasNarration ||
                  book.absDownloadedAt ||
                  showsReadingProgress(book, pageCount)
                ) &&
                'max-sm:hidden',
            )}
            style={{
              height: `${iconSize15}px`,
              minHeight: `${iconSize15}px`,
            }}
          >
            {isAbsBook && book.readingStatus !== 'finished' ? (
              <div
                className='text-neutral-content/70 flex min-w-0 justify-between text-xs'
                role='status'
              >
                <span className='truncate tabular-nums'>
                  {isPodcastShow ? episodeCountLabel : absTimeLabel}
                </span>
              </div>
            ) : (
              (book.progress || book.readingStatus || pageCount) && (
                <ReadingProgress
                  book={book}
                  showTimeRemaining={showTimeRemaining}
                  pageCount={pageCount}
                />
              )
            )}
            {mode === 'list' && tags.length > 0 && (
              // The tags only take the space left between the progress and the
              // icons, and clip (fading out) when it runs out. `w-0` zeroes their
              // min-content contribution, else a long tag list widens the whole
              // text column and pushes the icons out of the row.
              <div
                aria-label={_('Tags')}
                className={clsx(
                  'me-2 flex w-0 min-w-0 flex-1 items-center gap-1.5 overflow-hidden',
                  // Space from the progress only when it shows something.
                  '[:not(:empty)+&]:ms-1.5',
                  '[mask-image:linear-gradient(to_right,black_calc(100%-12px),transparent)]',
                  'rtl:[mask-image:linear-gradient(to_left,black_calc(100%-12px),transparent)]',
                  'eink:[mask-image:none]',
                )}
              >
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className='eink-bordered text-neutral-content/70 border-base-content/15 inline-flex h-3.5 shrink-0 items-center whitespace-nowrap rounded-sm border px-1 text-[10px] leading-none'
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}
            {/* Badges keep an 8px gap. Two buttons side by side sit 44px
                center to center, so their 44px hit areas meet and don't overlap.
                On a narrow card that puts the first one on a status badge, so a
                mouse gets the 8px gap here too, with 32px hit areas moved outward
                until they meet. */}
            <div
              className='flex shrink-0 items-center justify-center gap-x-2'
              style={
                {
                  '--action-gap': `${36 - iconSize15}px`,
                  '--action-shift': `calc(${16 - iconSize15 / 2}px - 0.25rem)`,
                } as React.CSSProperties
              }
            >
              {!appService?.isMobile && (
                <button
                  aria-label={_('Show Book Details')}
                  className={clsx(
                    'show-detail-button touch-target sm:opacity-0 sm:group-hover:opacity-100',
                    mode === 'grid' && 'max-sm:hidden',
                    'pointer-fine:has-[+.show-cloud-button]:before:w-[32px]! pointer-fine:has-[+.show-cloud-button]:before:-translate-x-(--action-shift) pointer-fine:has-[+.show-cloud-button]:rtl:before:translate-x-(--action-shift)',
                  )}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => {
                    showBookDetailsModal(book);
                  }}
                >
                  <div className='pt-0.5 sm:pt-px'>
                    <LiaInfoCircleSolid size={iconSize15} />
                  </div>
                </button>
              )}
              {(book.hasNarration || isAbsBook) && (
                <div
                  className='pt-0.5 sm:pt-px'
                  title={isAbsBook ? _('Audiobook') : _('Includes narration')}
                  aria-label={isAbsBook ? _('Audiobook') : _('Includes narration')}
                >
                  <LiaHeadphonesSolid size={iconSize15} />
                </div>
              )}
              {book.absDownloadedAt && (
                <div
                  className='pt-0.5 sm:pt-px'
                  title={_('Available Offline')}
                  aria-label={_('Available Offline')}
                >
                  <MdOutlineOfflinePin size={iconSize15} />
                </div>
              )}
              {hasCloudAction && (
                <button
                  aria-label={cloudAction.label}
                  title={hasUpdate ? cloudAction.state : undefined}
                  className={clsx(
                    'show-cloud-button touch-target [.show-detail-button+&]:ms-(--action-gap)',
                    mode === 'grid' && 'max-sm:hidden',
                    'pointer-fine:[.show-detail-button+&]:ms-0 pointer-fine:[.show-detail-button+&]:before:w-[32px]! pointer-fine:[.show-detail-button+&]:before:translate-x-(--action-shift) pointer-fine:[.show-detail-button+&]:rtl:before:-translate-x-(--action-shift)',
                  )}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleCloudAction}
                >
                  <cloudAction.Icon size={iconSize15} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BookItem;
