import React from 'react';
import { Book } from '@/types/book';
import { BookCoverImage } from '@/components/BookCoverImage';
import { useDefaultBookshelfCovers } from '@/hooks/useDefaultBookshelfCovers';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import { getHorizontalInsetStyle } from '@/utils/insets';

const MARGIN_PX = 32;

/**
 * The book's cover, whole and as large as fits, over the reader while the book
 * opens. Draws nothing when the book has no cover, covers are hidden, or in
 * e-ink mode, where a full-screen image leaves ghosting; the spinner beneath it
 * shows instead.
 */
const OpeningCover: React.FC<{
  book: Book;
  hidden: boolean;
  onClick: () => void;
  ref: React.Ref<HTMLImageElement>;
}> = ({ book, hidden, onClick, ref }) => {
  const { hideCovers } = useDefaultBookshelfCovers();
  const isEink = useSettingsStore((state) => !!state.settings.globalViewSettings?.isEink);
  const safeAreaInsets = useThemeStore((state) => state.safeAreaInsets);
  const isIPhoneDuo = useThemeStore((state) => state.isIPhoneDuo);
  if (hideCovers || isEink) return null;

  return (
    <BookCoverImage
      ref={ref}
      hidden={hidden}
      book={book}
      onLoad={(event) => {
        event.currentTarget.dataset['loaded'] = 'true';
      }}
      onClick={onClick}
      className='opening-cover bg-base-100 fixed inset-0 z-[100] h-full w-full object-contain p-8'
      style={{
        paddingTop: `${(safeAreaInsets?.top ?? 0) + MARGIN_PX}px`,
        paddingBottom: `${(safeAreaInsets?.bottom ?? 0) + MARGIN_PX}px`,
        ...getHorizontalInsetStyle(safeAreaInsets, isIPhoneDuo, MARGIN_PX),
      }}
    />
  );
};

export default OpeningCover;
