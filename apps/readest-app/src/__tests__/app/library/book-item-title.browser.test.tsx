import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BookItem from '@/app/library/components/BookItem';
import type { Book } from '@/types/book';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
await import('@/styles/globals.css');
afterEach(cleanup);

const book: Book = {
  hash: 'long-title',
  title: 'The long journey across the mountains and back again: an illustrated edition',
  author: 'Author',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
};

const renderTitle = (
  title: string,
  width: number,
  mode: 'list' | 'grid' = 'list',
  dir?: 'ltr' | 'rtl',
) => {
  render(
    <div dir={dir} style={{ width }}>
      <BookItem
        mode={mode}
        book={{ ...book, title }}
        coverFit='crop'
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
  return screen.getByRole('heading', { name: title });
};

describe('library book titles', () => {
  it.each([
    book.title,
    'LongUnbrokenBookTitle'.repeat(6),
  ])('shows all lines in a phone-width list for %s', async (title) => {
    await page.viewport(390, 844);
    const heading = renderTitle(title, 358);

    expect(heading.clientHeight).toBeGreaterThan(parseFloat(getComputedStyle(heading).lineHeight));
    expect(heading.scrollHeight).toBe(heading.clientHeight);
    expect(heading.scrollWidth).toBe(heading.clientWidth);
    expect(screen.getByText(book.author).getBoundingClientRect().top).toBeGreaterThanOrEqual(
      heading.getBoundingClientRect().bottom,
    );
  });

  it('keeps titles to one line in a wide list', async () => {
    await page.viewport(1024, 768);
    const heading = renderTitle(book.title, 400);

    expect(heading.clientHeight).toBeCloseTo(parseFloat(getComputedStyle(heading).lineHeight), 0);
    expect(heading.scrollHeight).toBeGreaterThan(heading.clientHeight);
  });

  // A title in the other script than the UI's is cut at its own end, so its
  // first character stays in the tile. Wider grids keep one line; a phone grid
  // gives it two and cuts the second.
  it.each([
    ['rtl', 1024, "A Room of One's Own and Three Guineas, with other essays"],
    [
      'ltr',
      1024,
      'غرفة تخص المرء وحده ومقالات أخرى عن الكتابة والنساء والحرية والعمل والمال والفن في المدينة الحديثة',
    ],
    ['rtl', 390, "A Room of One's Own and Three Guineas, with other essays"],
    [
      'ltr',
      390,
      'غرفة تخص المرء وحده ومقالات أخرى عن الكتابة والنساء والحرية والعمل والمال والفن في المدينة الحديثة',
    ],
  ] as const)('keeps the start of a title visible in a %s grid at %ipx', async (dir, width, title) => {
    await page.viewport(width, 844);
    const heading = renderTitle(title, 160, 'grid', dir);
    const first = document.createRange();
    first.setStart(heading.firstChild!, 0);
    first.setEnd(heading.firstChild!, 1);
    const box = heading.getBoundingClientRect();
    // A glyph's box can reach past its line by a pixel when the font's ascent
    // and descent are taller than the line (a fallback font before Inter has
    // loaded), so a line is placed by its middle.
    const middle = (rect: DOMRect) => (rect.top + rect.bottom) / 2;

    if (width < 640) expect(heading.scrollHeight).toBeGreaterThan(heading.clientHeight);
    else expect(heading.scrollWidth).toBeGreaterThan(heading.clientWidth);
    expect(first.getBoundingClientRect().left).toBeGreaterThanOrEqual(box.left - 0.5);
    expect(first.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 0.5);
    expect(middle(first.getBoundingClientRect())).toBeGreaterThan(box.top);
    expect(middle(first.getBoundingClientRect())).toBeLessThan(
      box.top + parseFloat(getComputedStyle(heading).lineHeight),
    );
    if (width < 640) {
      // The cut second line starts at the title's own start, so its ellipsis
      // has room at its end. Pushed against the other side, Blink clipped it.
      const text = document.createRange();
      text.selectNodeContents(heading);
      const lines = [...text.getClientRects()].filter((line) => middle(line) < box.bottom);
      const second = lines[lines.length - 1]!;
      if (dir === 'rtl') expect(second.left).toBeCloseTo(box.left, 0);
      else expect(second.right).toBeCloseTo(box.right, 0);
    }
  });

  // ...but still lines up with the UI, as every other title does.
  it.each([
    ['rtl', 'Night and Day', 'right'],
    ['ltr', 'الأمواج', 'left'],
  ] as const)('aligns a short title with a %s grid', async (dir, title, side) => {
    await page.viewport(390, 844);
    const heading = renderTitle(title, 160, 'grid', dir);
    const text = document.createRange();
    text.selectNodeContents(heading);
    // The title column: on a phone the heading shrinks to its text.
    const box = heading.parentElement!.getBoundingClientRect();

    expect(text.getBoundingClientRect().width).toBeLessThan(box.width - 40);
    expect(text.getBoundingClientRect()[side]).toBeCloseTo(box[side], 0);
  });

  it('keeps titles to one line in a wide grid', async () => {
    await page.viewport(1024, 768);
    const heading = renderTitle(book.title, 160, 'grid');

    expect(heading.clientHeight).toBeCloseTo(parseFloat(getComputedStyle(heading).lineHeight), 0);
    expect(heading.scrollWidth).toBeGreaterThan(heading.clientWidth);
  });

  // "This Side of Paradise" and "A Room of One's Own" were cut after one line
  // on a phone (#8822).
  it.each([
    ['Latin', book.title],
    ['unbroken', 'LongUnbrokenBookTitle'.repeat(6)],
    ['Arabic', 'غرفة تخص المرء وحده ومقالات أخرى عن الكتابة والنساء والحرية'],
    ['CJK', '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。'],
  ])('gives a %s title two lines in a phone-width grid', async (_label, title) => {
    await page.viewport(390, 844);
    const heading = renderTitle(title, 160, 'grid');
    const lineHeight = parseFloat(getComputedStyle(heading).lineHeight);

    expect(heading.clientHeight).toBeCloseTo(2 * lineHeight, 0);
    // Every line that shows stays inside the tile.
    const text = document.createRange();
    text.selectNodeContents(heading);
    const box = heading.getBoundingClientRect();
    for (const line of text.getClientRects()) {
      if (line.top >= box.bottom) continue;
      expect(line.left).toBeGreaterThanOrEqual(box.left - 0.5);
      expect(line.right).toBeLessThanOrEqual(box.right + 0.5);
    }
  });

  it('keeps a short title to one line in a phone-width grid', async () => {
    await page.viewport(390, 844);
    const heading = renderTitle('Emma', 160, 'grid');

    expect(heading.clientHeight).toBeCloseTo(parseFloat(getComputedStyle(heading).lineHeight), 0);
  });
});
