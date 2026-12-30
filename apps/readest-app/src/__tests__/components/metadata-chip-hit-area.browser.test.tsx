/**
 * Book Details' author, subject and tag chips open the library's group for
 * their value. They are drawn 24px tall, under the 32px minimum hit target in
 * DESIGN.md, so each chip's hit area reaches past its outline, without taking
 * a tap meant for the chip on the next row.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from 'vitest/browser';
import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import BookDetailView from '@/components/metadata/BookDetailView';
import { DropdownProvider } from '@/context/DropdownContext';
import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/store/settingsStore', () => {
  const state = {
    settings: {
      metadataSeriesCollapsed: true,
      metadataOthersCollapsed: false,
      metadataDescriptionCollapsed: true,
      libraryHideCovers: false,
    },
  };
  return {
    useSettingsStore: (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: null, systemUIVisible: false, statusBarHeight: 0 }),
}));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => {} }));
vi.mock('@/helpers/settings', () => ({ saveSysSettings: vi.fn() }));
vi.mock('@/utils/open', () => ({ openExternalUrl: vi.fn(), openReadingLink: vi.fn() }));
vi.mock('@/components/BookCover', () => ({ __esModule: true, default: () => null }));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

afterEach(() => cleanup());

const AUTHORS = ['Terry Pratchett', 'Neil Gaiman'];
const MORE_AUTHORS = [...AUTHORS, 'Ursula K. Le Guin', 'Gregory Maguire'];
const SUBJECTS = ['Fantasy', 'Humor', 'Apocalypse'];
const TAGS = ['to read', 'favorites', 'signed copy', 'book club', 'library', 'gift', 'audio'];

const renderDetails = (authors: string[], clickable = true, dir = 'ltr') => {
  const book = {
    hash: 'abc123',
    title: 'Good Omens',
    author: authors.join(', '),
    format: 'EPUB',
    tags: TAGS,
    createdAt: 0,
    updatedAt: 0,
  } as unknown as Book;
  const metadata = {
    title: 'Good Omens',
    author: authors.map((name) => ({ name })),
    subject: SUBJECTS,
  } as unknown as BookMetadata;
  return render(
    <div dir={dir} style={{ width: 340 }}>
      <DropdownProvider>
        <BookDetailView
          book={book}
          metadata={metadata}
          fileSize={1024}
          onDelete={vi.fn()}
          onDeleteCloudBackup={vi.fn()}
          onDeleteLocalCopy={vi.fn()}
          onMetadataValueClick={clickable ? vi.fn() : undefined}
        />
      </DropdownProvider>
    </div>,
  );
};

const hitAt = (x: number, y: number) =>
  document.elementFromPoint(x, y)?.closest('button, [role="button"]');
// How tall a target is to a tap down through its middle, and how much of
// it a neighbor takes.
const measure = (target: Element) => {
  const { top, bottom, left, width } = target.getBoundingClientRect();
  const x = left + width / 2;
  let hit = 0;
  let stolen = 0;
  for (let y = Math.floor(top) - 12; y < bottom + 12; y += 1) {
    const found = hitAt(x, y + 0.5);
    if (found === target) hit += 1;
    else if (y >= top && y < bottom) stolen += 1;
  }
  return `${target.textContent}: ${hit >= 32 && stolen === 0 ? 'ok' : `${hit}px, ${stolen}px stolen`}`;
};

it('gives every clickable chip a 32px hit area that stays off its neighbors', () => {
  renderDetails(AUTHORS);

  const chipsIn = (label: string, names: string[]) => {
    const section = screen.getByText(label).closest('.col-span-full') as HTMLElement;
    return names.map((name) => within(section).getByRole('button', { name }));
  };
  const chips = [
    ...chipsIn('Authors', AUTHORS),
    ...chipsIn('Subjects', SUBJECTS),
    ...chipsIn('Tags', TAGS),
  ];
  // the tags wrap, so some chips have a chip above or below them
  expect(new Set(chips.map((chip) => chip.getBoundingClientRect().top)).size).toBeGreaterThan(3);

  expect(chips.map((chip) => measure(chip))).toEqual(
    chips.map((chip) => `${chip.textContent}: ok`),
  );
});

// The names in the author line are inline text: the Author chips are the
// keyboard path and the full-size target for the same click (WCAG 2.5.8's
// inline and equivalent exceptions).
describe('the author line under the title', () => {
  const authorLine = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('.title-author p:nth-child(2)')!;
  // whole pixels: the names split the text into runs, which can move it 0.03px
  const layout = (line: HTMLElement) => {
    const { top, left, width, height } = line.getBoundingClientRect();
    return [top, left, width, height, line.scrollHeight].map(Math.round);
  };

  it('keeps the line where it was, clamped as it was, in either direction', () => {
    for (const dir of ['ltr', 'rtl'])
      for (const authors of [AUTHORS, MORE_AUTHORS]) {
        const before = layout(authorLine(renderDetails(authors, false, dir).container));
        cleanup();

        const line = authorLine(renderDetails(authors, true, dir).container);
        expect(within(line).getAllByRole('button')).toHaveLength(authors.length);
        expect(layout(line)).toEqual(before);
        cleanup();
      }
    // the longer line runs past one line, so the check covers a clamped one
    expect(layout(authorLine(renderDetails(MORE_AUTHORS).container))[4]).toBeGreaterThan(30);
  });

  // A Tab that stopped on the names would stop on each author twice.
  it('leaves the names out of the Tab order', async () => {
    const { container } = renderDetails(AUTHORS);

    container.querySelector<HTMLElement>('[aria-label="View Book Cover"]')!.focus();
    await userEvent.keyboard('{Tab}');

    const actions = container.querySelector('.title-author > div:last-child')!;
    expect(actions.contains(document.activeElement)).toBe(true);
  });
});
