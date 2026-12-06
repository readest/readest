import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';
import { INDETERMINATE_PROGRESS } from '@/utils/transfer';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
await import('@/styles/globals.css');

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset['eink'];
});

const book: Book = {
  hash: 'cloud-only',
  title: 'Moby Dick',
  author: 'Herman Melville',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
  uploadedAt: 1,
};
const renderDownloading = (transferProgress: number) => {
  render(
    <div style={{ width: 160 }}>
      <BookItem
        book={book}
        mode='grid'
        coverFit='crop'
        isSelectMode={false}
        bookSelected={false}
        transferProgress={transferProgress}
        handleBookUpload={vi.fn()}
        handleBookDownload={vi.fn()}
        showBookDetailsModal={vi.fn()}
        showTimeRemaining={false}
      />
    </div>,
  );
  const overlay = screen.getByRole('progressbar');
  return { overlay, progress: overlay.firstElementChild as HTMLElement };
};
const center = (box: DOMRect): [number, number] => [
  box.left + box.width / 2,
  box.top + box.height / 2,
];
const transparent = 'rgba(0, 0, 0, 0)';

describe("a book's cover while the book downloads", () => {
  const progresses = [
    ['a percentage', 7],
    ['a spinner', INDETERMINATE_PROGRESS],
  ] as const;

  // E-ink can't show a translucent wash over the art. A solid panel over the whole cover left the
  // shelf with an empty cover until the book had downloaded; the cover stays in view instead, with
  // the progress on a small solid chip in its middle.
  describe('on e-ink', () => {
    beforeEach(() => {
      document.documentElement.dataset['eink'] = 'true';
    });

    it.each(progresses)('keeps the cover in view, with %s on a bordered chip', (_, value) => {
      const { overlay, progress } = renderDownloading(value);
      const wash = getComputedStyle(overlay);
      expect(wash.backgroundColor, 'what covers the cover').toBe(transparent);
      expect(wash.borderTopWidth).toBe('0px');

      const chip = progress.getBoundingClientRect();
      const cover = overlay.getBoundingClientRect();
      expect(getComputedStyle(progress).backgroundColor).not.toBe(transparent);
      expect(getComputedStyle(progress).borderTopWidth).toBe('1px');
      expect(chip.width * chip.height).toBeLessThan((cover.width * cover.height) / 20);
      const [x, y] = center(chip);
      const [cx, cy] = center(cover);
      expect(x).toBeCloseTo(cx, 0);
      expect(y).toBeCloseTo(cy, 0);
    });
  });

  it.each(progresses)('is dimmed elsewhere, with %s in its middle', (_, value) => {
    const { overlay, progress } = renderDownloading(value);
    expect(getComputedStyle(overlay).backgroundColor).not.toBe(transparent);
    const shown = (progress.firstElementChild ?? progress).getBoundingClientRect();
    const [x, y] = center(shown);
    const [cx, cy] = center(overlay.getBoundingClientRect());
    expect(x).toBeCloseTo(cx, 0);
    expect(y).toBeCloseTo(cy, 0);
  });
});
