import clsx from 'clsx';
import Image from 'next/image';
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Book } from '@/types/book';
import { LibraryCoverFitType, LibraryViewModeType } from '@/types/settings';
import { formatAuthors, formatTitle } from '@/utils/book';
import { getFallbackCoverColor } from '@/utils/cover';
import { getInitializedAppService } from '@/services/environment';
import { getCoverThumbnailHash, observeCoverForThumbnail } from '@/services/coverThumbnailService';
import { useDefaultBookshelfCovers } from '@/hooks/useDefaultBookshelfCovers';
import { useBookCoverUrl } from '@/hooks/useBookCoverUrl';
import { useLibraryStore } from '@/store/libraryStore';

export const HideBookCoversContext = createContext<boolean | undefined>(undefined);
export const PlainPlaceholderCoversContext = createContext<boolean | undefined>(undefined);
// Cover proportions by image URL, so a tile mounted again on scroll (a masonry
// shelf) takes its size before the image reports `load`, not a frame after.
const coverAspectRatios = new Map<string, number>();

interface BookCoverProps {
  book: Book;
  mode?: LibraryViewModeType;
  coverFit?: LibraryCoverFitType;
  className?: string;
  imageClassName?: string;
  showSpine?: boolean;
  isPreview?: boolean;
  onImageError?: () => void;
  /** The shown cover's width/height, or null when no cover image is shown. */
  onAspectRatioChange?: (ratio: number | null) => void;
}

const BookCover: React.FC<BookCoverProps> = memo<BookCoverProps>(
  ({
    book,
    mode = 'grid',
    coverFit = 'crop',
    showSpine = false,
    className,
    imageClassName,
    isPreview,
    onImageError,
    onAspectRatioChange,
  }) => {
    const coverRef = useRef<HTMLDivElement>(null);
    const bookRef = useRef(book);
    bookRef.current = book;
    const [imageLoaded, setImageLoaded] = useState(false);
    const [imageError, setImageError] = useState(false);
    const [failedThumbnailUrl, setFailedThumbnailUrl] = useState<string | null>(null);
    const thumbnail = useLibraryStore((state) => state.coverThumbnails.get(book.hash));
    const thumbnailHash = getCoverThumbnailHash(book);
    // Reported by the worker this session.
    const reportedThumbnail = thumbnail?.coverHash === thumbnailHash ? thumbnail.url : null;
    // Otherwise the file an earlier session cached for this cover: tried first,
    // and requested from the worker if it fails to load.
    const matchingThumbnail =
      reportedThumbnail ?? getInitializedAppService()?.getCoverThumbnailUrl(book) ?? null;
    const usableThumbnail = matchingThumbnail === failedThumbnailUrl ? null : matchingThumbnail;
    const metadataCoverImageUrl = book.metadata?.coverImageUrl || null;
    const shelfHideCovers = useContext(HideBookCoversContext);
    const defaultShelfCovers = useDefaultBookshelfCovers();
    const hideCovers = shelfHideCovers ?? defaultShelfCovers.hideCovers;
    // Where covers show as thumbnails only, the title panel stands in until one is made.
    const thumbnailsOnly = getInitializedAppService()?.coverThumbnailsOnly;
    const localCover = useBookCoverUrl(
      hideCovers || metadataCoverImageUrl || usableThumbnail || thumbnailsOnly ? null : book,
      coverRef,
    );
    const coverImageUrl = metadataCoverImageUrl || usableThumbnail || localCover;
    const displayCoverUrl = hideCovers || coverImageUrl === '_blank' ? null : coverImageUrl;
    const ratioKey =
      book.coverImageUrl === undefined && localCover
        ? `${book.hash}:${thumbnailHash ?? ''}`
        : displayCoverUrl;
    const shelfPlainCovers = useContext(PlainPlaceholderCoversContext);
    // Hidden covers and the plain option share the neutral title panel.
    const plainFallback =
      hideCovers || (shelfPlainCovers ?? defaultShelfCovers.plainPlaceholderCovers);
    const showFallback = !displayCoverUrl || imageError;
    const author = showFallback ? formatAuthors(book.author || book.metadata?.author || '') : '';

    const shouldShowSpine = showSpine && !hideCovers && imageLoaded && !imageError;

    const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
      setImageLoaded(true);
      setImageError(false);
      const img = e.currentTarget;
      if (onAspectRatioChange && img.naturalWidth > 0 && img.naturalHeight > 0) {
        if (ratioKey) coverAspectRatios.set(ratioKey, img.naturalWidth / img.naturalHeight);
        onAspectRatioChange(img.naturalWidth / img.naturalHeight);
      }
    };

    const handleImageError = () => {
      if (!metadataCoverImageUrl && usableThumbnail && book.coverImageUrl) {
        setFailedThumbnailUrl(usableThumbnail);
        setImageLoaded(false);
        setImageError(false);
        return;
      }
      setImageLoaded(false);
      setImageError(true);
      onAspectRatioChange?.(null);
      onImageError?.();
    };

    // Reset during render, not in an effect: a cached cover can report `load`
    // before a mount effect runs, and the effect would then hide the spine for
    // good (a carousel remounts covers as they scroll back into view).
    const [prevCoverImageUrl, setPrevCoverImageUrl] = useState(coverImageUrl);
    if (coverImageUrl !== prevCoverImageUrl) {
      setPrevCoverImageUrl(coverImageUrl);
      setImageLoaded(false);
      setImageError(false);
    }

    useLayoutEffect(() => {
      // A hidden cover drops the shape of the one shown before it.
      const ratio = ratioKey ? coverAspectRatios.get(ratioKey) : null;
      if (ratio !== undefined) onAspectRatioChange?.(ratio);
    }, [ratioKey]);

    // A thumbnail reported after a failed load may sit at the same path, now written.
    useEffect(() => {
      setFailedThumbnailUrl(null);
    }, [book.hash, thumbnailHash, reportedThumbnail]);

    useEffect(() => {
      const element = coverRef.current;
      const appService = getInitializedAppService();
      if (
        !element ||
        hideCovers ||
        !book.coverImageUrl ||
        metadataCoverImageUrl ||
        usableThumbnail ||
        !appService?.supportsCoverThumbnailOptimization
      ) {
        return;
      }
      return observeCoverForThumbnail(element, () =>
        appService.requestCoverThumbnail(bookRef.current),
      );
    }, [
      book.hash,
      thumbnailHash,
      book.coverImageUrl,
      book.deletedAt,
      usableThumbnail,
      metadataCoverImageUrl,
      hideCovers,
    ]);

    return (
      <div
        ref={coverRef}
        className={clsx('book-cover-container relative flex h-full w-full', className)}
      >
        {coverFit === 'crop' ? (
          <>
            {displayCoverUrl && (
              <Image
                src={displayCoverUrl}
                alt={book.title}
                fill={true}
                loading='lazy'
                draggable={false}
                className={clsx(
                  'cover-image crop-cover-img object-cover',
                  imageError && 'invisible',
                  imageClassName,
                )}
                onLoad={handleImageLoad}
                onError={handleImageError}
              />
            )}
            <div
              className={`book-spine absolute inset-0 ${shouldShowSpine ? 'visible' : 'invisible'}`}
            />
          </>
        ) : (
          <div className={clsx('flex h-full w-full justify-start')}>
            <div
              className={clsx(
                'flex h-full max-h-full',
                mode === 'grid' ? 'items-end' : 'items-center',
              )}
            >
              {displayCoverUrl && (
                <Image
                  src={displayCoverUrl}
                  alt={book.title}
                  width={0}
                  height={0}
                  sizes='100vw'
                  loading='lazy'
                  draggable={false}
                  className={clsx(
                    'cover-image fit-cover-img h-auto max-h-full w-auto max-w-full shadow-md',
                    imageError && 'invisible',
                    imageClassName,
                  )}
                  onLoad={handleImageLoad}
                  onError={handleImageError}
                />
              )}
              <div
                className={`book-spine absolute inset-0 ${shouldShowSpine ? 'visible' : 'invisible'}`}
              />
            </div>
          </div>
        )}

        <div
          className={clsx(
            'fallback-cover absolute inset-0',
            !showFallback && 'invisible',
            'text-center font-serif font-medium',
            plainFallback
              ? ['text-neutral-content p-2', isPreview ? 'bg-base-200/50' : 'bg-base-100']
              : 'eink-bordered eink:text-base-content flex flex-col overflow-hidden border border-current/35 p-[10%] ps-[14%]',
            imageClassName,
          )}
          style={
            !showFallback || plainFallback
              ? undefined
              : {
                  backgroundColor: getFallbackCoverColor(book.hash || ''),
                  color: '#fff8e7',
                }
          }
        >
          {!showFallback ? null : plainFallback ? (
            <>
              <div className='flex h-1/2 items-center justify-center'>
                <span
                  className={clsx(
                    'w-full min-w-0 [overflow-wrap:anywhere]',
                    isPreview ? 'line-clamp-2' : mode === 'grid' ? 'line-clamp-3' : 'line-clamp-2',
                    isPreview ? 'text-[0.5em]' : mode === 'grid' ? 'text-lg' : 'text-sm',
                  )}
                >
                  {formatTitle(book.title)}
                </span>
              </div>
              <div className='h-1/6'></div>
              <div className='flex h-1/3 items-center justify-center'>
                <span
                  className={clsx(
                    'text-neutral-content/50 line-clamp-1',
                    isPreview ? 'text-[0.4em]' : mode === 'grid' ? 'text-base' : 'text-xs',
                  )}
                >
                  {author}
                </span>
              </div>
            </>
          ) : (
            <>
              <div
                aria-hidden='true'
                className='fallback-cover-spine eink:opacity-100 absolute inset-y-0 start-[4%] border-s border-current opacity-35'
              />
              {mode === 'grid' &&
                !isPreview &&
                book.format &&
                !['ABS', 'OPDSAUDIO', 'BOOKORBIT'].includes(book.format) && (
                  <span className='fallback-cover-format shrink-0 font-sans text-[10px] leading-none tracking-widest'>
                    {book.format.toUpperCase()}
                  </span>
                )}
              <div className='flex min-h-0 flex-1 items-center justify-center py-[8%]'>
                <span
                  dir='auto'
                  className={clsx(
                    'fallback-cover-title line-clamp-3 w-full min-w-0 leading-tight [overflow-wrap:anywhere]',
                    isPreview ? 'text-[0.5em]' : mode === 'grid' ? 'text-lg' : 'text-xs',
                  )}
                >
                  {formatTitle(book.title)}
                </span>
              </div>
              {mode === 'grid' && author && (
                <div className='flex shrink-0 flex-col items-center gap-2'>
                  {!isPreview && (
                    <div
                      aria-hidden='true'
                      className='eink:opacity-100 h-px w-6 bg-current opacity-55'
                    />
                  )}
                  <span
                    dir='auto'
                    className={clsx(
                      'fallback-cover-author line-clamp-2 leading-snug',
                      isPreview ? 'text-[0.4em]' : 'text-xs',
                    )}
                  >
                    {author}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  },
  (prevProps, nextProps) => {
    return (
      prevProps.book.hash === nextProps.book.hash &&
      getCoverThumbnailHash(prevProps.book) === getCoverThumbnailHash(nextProps.book) &&
      prevProps.book.deletedAt === nextProps.book.deletedAt &&
      prevProps.book.coverImageUrl === nextProps.book.coverImageUrl &&
      prevProps.book.metadata?.coverImageUrl === nextProps.book.metadata?.coverImageUrl &&
      prevProps.book.updatedAt === nextProps.book.updatedAt &&
      prevProps.mode === nextProps.mode &&
      prevProps.coverFit === nextProps.coverFit &&
      prevProps.isPreview === nextProps.isPreview &&
      prevProps.showSpine === nextProps.showSpine &&
      prevProps.className === nextProps.className &&
      prevProps.imageClassName === nextProps.imageClassName
    );
  },
);

BookCover.displayName = 'BookCover';

export default BookCover;
