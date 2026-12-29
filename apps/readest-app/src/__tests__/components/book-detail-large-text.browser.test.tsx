/**
 * Book Details at a large Android system font size, measured with real layout.
 *
 * The system font size grows text and line height only: rem and px stay as they
 * are. At 2x the title and author pushed the action icons out of their fixed
 * 128px header onto "Metadata", and on a tablet the three narrow columns cut
 * words off ("Feedbook", "December").
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';
import BookDetailView from '@/components/metadata/BookDetailView';
import { DropdownProvider } from '@/context/DropdownContext';
import '@/styles/globals.css';

const zoom = vi.hoisted(() => ({ value: 1 }));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/style')>()),
  getTextZoom: () => zoom.value,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/store/settingsStore', () => {
  const state = { settings: {} };
  return {
    useSettingsStore: (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/context/EnvContext', () => {
  const env = { envConfig: {}, appService: {} };
  return { useEnv: () => env };
});

vi.mock('@/services/statistics/statisticsDb', () => ({
  StatisticsDb: {
    open: async () => ({
      getBookStats: async () => [
        { bookMd5: 'abc123', title: '', authors: '', seconds: 7200, pages: 112, lastRead: 1.79e9 },
      ],
    }),
  },
}));

// Pulled in by the cover viewer (reader's ImageViewer); not under test here.
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, systemUIVisible: false, statusBarHeight: 0 }),
}));

vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: () => {},
}));

vi.mock('@/helpers/settings', () => ({
  saveSysSettings: vi.fn(),
}));

vi.mock('@/components/BookCover', () => ({
  __esModule: true,
  default: () => null,
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

afterEach(() => cleanup());

// The dialog's content width on each: a full-width sheet, and a 480px box.
const PHONE = { viewport: 412, content: 364 };
const TABLET = { viewport: 800, content: 433 };

/** Android's text zoom: text renders at its own size times factor, lengths untouched. */
const zoomText = (root: HTMLElement, factor: number) => {
  const texts = [...root.querySelectorAll<HTMLElement>('*')].filter((el) =>
    [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()),
  );
  const sizes = texts.map((el) => parseFloat(getComputedStyle(el).fontSize));
  texts.forEach((el, i) => {
    el.style.fontSize = `${sizes[i]! * factor}px`;
  });
};

const renderView = async (
  screenSize: typeof PHONE,
  factor: number,
  publisher = 'Feedbooks',
): Promise<void> => {
  await page.viewport(screenSize.viewport, 900);
  zoom.value = factor;
  const date = new Date(2026, 11, 29).getTime();
  const { container } = render(
    <DropdownProvider>
      <div style={{ width: screenSize.content }}>
        <BookDetailView
          book={
            {
              hash: 'abc123',
              title: "Alice's Adventures in Wonderland",
              author: 'Lewis Carroll',
              format: 'EPUB',
              createdAt: date,
              updatedAt: date,
              downloadedAt: date,
            } as Book
          }
          metadata={{ publisher, published: '1897-01-01', language: 'en' } as BookMetadata}
          fileSize={404_630}
          onEdit={vi.fn()}
          onUpload={vi.fn()}
          onDelete={vi.fn()}
        />
      </div>
    </DropdownProvider>,
  );
  await screen.findByText('Reading Time');
  await document.fonts.ready;
  zoomText(container, factor);
};

const label = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('span.font-bold')].find(
    (el) => el.textContent === text,
  )!;
const top = (el: Element) => el.getBoundingClientRect().top;
const cutOffCells = () =>
  [...document.querySelectorAll<HTMLElement>('.grid > div')]
    .filter((cell) => cell.scrollWidth > cell.clientWidth)
    .map((cell) => cell.textContent);
const columnsOf = (text: string) =>
  getComputedStyle(label(text).closest('.grid')!).gridTemplateColumns.split(' ').length;

describe.each([
  ['phone', PHONE],
  ['tablet', TABLET],
])('Book Details at the largest system font size (%s)', (_name, size) => {
  it('keeps the action icons above the Metadata heading', async () => {
    await renderView(size, 2);
    const icons = screen.getByTitle('Edit Metadata').getBoundingClientRect();
    expect(icons.bottom).toBeLessThanOrEqual(top(screen.getByText('Metadata')));
  });

  it('shows every label and value whole', async () => {
    await renderView(size, 2);
    expect(cutOffCells()).toEqual([]);
    // On one line each, not broken inside the word.
    for (const word of ['Publisher', 'Published', 'Identifier']) {
      expect(label(word).getClientRects().length, word).toBe(1);
    }
  });
});

it('wraps a word wider than its column instead of cutting it off', async () => {
  await renderView(TABLET, 1, 'Donaudampfschifffahrtsgesellschaft');
  expect(cutOffCells()).toEqual([]);
});

it('keeps the 128px header and three columns at the default font size', async () => {
  await renderView(TABLET, 1);
  const header = document.querySelector('.title-author')!.parentElement!;
  expect(header.getBoundingClientRect().height).toBe(128);
  for (const text of ['Publisher', 'Series Index', 'Reading Time']) {
    expect(columnsOf(text), text).toBe(3);
  }
});
