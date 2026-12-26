import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
// The cover reports its shape when the test says its image has loaded.
let reportCoverAspect: ((ratio: number | null) => void) | undefined;
vi.mock('@/components/BookCover', () => ({
  default: ({ onAspectRatioChange }: { onAspectRatioChange?: (ratio: number | null) => void }) => {
    reportCoverAspect = onAspectRatioChange;
    return null;
  },
}));
await import('@/styles/globals.css');

afterEach(() => {
  cleanup();
  reportCoverAspect = undefined;
});

const book: Book = {
  hash: 'audiobook',
  title: 'An Audiobook',
  author: 'Narrator',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
};
const renderTile = (masonry = false, width = 120) => {
  const { container } = render(
    <div style={{ width }}>
      <BookItem
        book={book}
        mode='grid'
        masonry={masonry}
        coverFit='fit'
        isSelectMode={false}
        bookSelected={false}
        transferProgress={null}
        handleBookUpload={vi.fn()}
        handleBookDownload={vi.fn()}
        showBookDetailsModal={vi.fn()}
        showTimeRemaining={false}
      />
    </div>,
  );
  const tile = container.firstElementChild as HTMLElement;
  const cover = container.querySelector<HTMLElement>('.bookitem-main')!;
  return { tile, cover };
};
const loadCover = (ratio: number) => act(() => reportCoverAspect!(ratio));

// The shelf is a virtual list of grid rows, sized by measuring them (rounded to
// whole pixels). A row whose height changed as its covers loaded moved the shelf
// under the reader's finger: on iOS, scrolling through square audiobook covers
// jumped back (#8485).
describe('a Grid (Fit) tile', () => {
  it.each([
    ['square', 1],
    ['wide', 16 / 9],
    ['2:3', 2 / 3],
  ])('keeps its exact height when a %s cover loads', (_, ratio) => {
    for (const width of [97, 120, 133.3, 181.7]) {
      const { tile, cover } = renderTile(false, width);
      const before = tile.getBoundingClientRect();
      const cellBottom = cover.getBoundingClientRect().bottom;

      loadCover(ratio);

      expect(tile.getBoundingClientRect().height, `tile height at ${width}px`).toBe(before.height);
      // The box still hugs the cover (#4234), at the bottom of the cell.
      const box = cover.getBoundingClientRect();
      expect(box.width / box.height, 'cover box shape').toBeCloseTo(ratio, 1);
      expect(box.bottom, 'cover box bottom').toBeCloseTo(cellBottom, 1);
      cleanup();
    }
  });

  it('in a masonry shelf, still grows or shrinks with its cover', () => {
    const { tile } = renderTile(true);
    const before = tile.getBoundingClientRect().height;

    loadCover(1);

    expect(tile.getBoundingClientRect().height).toBeLessThan(before - 20);
  });
});
