/**
 * Book details in an RTL UI: the file size ("520.41 kB", formatted en-US) and
 * the identifier are left-to-right text inside right-to-left cells. The size
 * was reordered to "kB 520.41", and a long identifier was cut from its start.
 * So were an English title and author line.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';

import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';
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
      // The "File Path" entry lives under the Metadata section; tests below
      // depend on it being expanded by default so the row is in the DOM.
      metadataOthersCollapsed: false,
      metadataDescriptionCollapsed: false,
      libraryHideCovers: false,
    },
  };
  const useSettingsStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;
  return { useSettingsStore };
});

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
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

vi.mock('@/utils/open', () => ({
  openExternalUrl: vi.fn(),
  openReadingLink: vi.fn(),
}));

vi.mock('@/components/BookCover', () => ({
  __esModule: true,
  default: () => null,
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

vi.mock('next/image', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    // biome-ignore lint/a11y/useAltText: test mock
    return <img {...props} />;
  },
}));

beforeEach(async () => {
  await page.viewport(420, 800);
  document.documentElement.dir = 'rtl';
  document.documentElement.classList.add('ui-rtl');
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
  document.documentElement.classList.remove('ui-rtl');
});

const IDENTIFIER = 'urn:uuid:0c6b3a7e5c334d6a9f5e2a1b4c8d9e0f0c6b3a7e5c334d6a9f5e';

const renderView = (
  props: Partial<Pick<Book, 'title' | 'author'>> = {},
  onMetadataValueClick?: () => void,
) =>
  render(
    <DropdownProvider>
      <BookDetailView
        book={
          {
            hash: 'abc123',
            title: 'Test Book',
            author: 'Test Author',
            format: 'EPUB',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            ...props,
          } as Book
        }
        metadata={{ identifier: IDENTIFIER } as BookMetadata}
        fileSize={532_900}
        onDelete={vi.fn()}
        onDeleteCloudBackup={vi.fn()}
        onDeleteLocalCopy={vi.fn()}
        onMetadataValueClick={onMetadataValueClick}
      />
    </DropdownProvider>,
  );

const cellValue = (label: string) =>
  [...document.querySelectorAll('span.font-bold')].find((el) => el.textContent === label)!
    .nextElementSibling as HTMLElement;

const charRect = (el: HTMLElement, char: string) => {
  const node = el.firstChild as Text;
  const index = node.data.indexOf(char);
  const range = document.createRange();
  range.setStart(node, index);
  range.setEnd(node, index + 1);
  return range.getBoundingClientRect();
};

it('reads the file size as number then unit', () => {
  renderView();
  const size = cellValue('File Size');
  expect(size.textContent).toContain('520.41');
  expect(charRect(size, '5').left).toBeLessThan(charRect(size, 'k').left);
});

it('shows the start of a long identifier', () => {
  renderView();
  const identifier = cellValue('Identifier');
  const box = identifier.getBoundingClientRect();
  const first = charRect(identifier, 'u');
  expect(first.left).toBeGreaterThanOrEqual(box.left - 1);
  expect(first.right).toBeLessThanOrEqual(box.right + 1);
});

// The ellipsis goes to the end of the line's direction: in an RTL line it covered
// the first letters of an English name ("…b Zimmer, Alice Brown und").
const expectCutAtEnd = (text: string) => {
  const line = [...document.querySelectorAll<HTMLElement>('.title-author p')].find((el) =>
    el.textContent!.startsWith(text),
  )!;
  expect(line.scrollHeight).toBeGreaterThan(line.clientHeight);
  expect(getComputedStyle(line).direction).toBe('ltr');
  // Blink draws it after the text, which ends at the line's right edge here, and
  // clips it at the box. Measured by text node: a name the line is cut in has the
  // ellipsis in its own box.
  const range = document.createRange();
  const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let textRight = 0;
  while (texts.nextNode()) {
    range.selectNodeContents(texts.currentNode);
    textRight = Math.max(textRight, range.getBoundingClientRect().right);
  }
  expect(line.getBoundingClientRect().right - textRight).toBeGreaterThan(
    parseFloat(getComputedStyle(line).fontSize),
  );
  expect(line.closest('.title-author')!.parentElement!.scrollWidth).toBeLessThanOrEqual(
    line.closest('.title-author')!.parentElement!.clientWidth,
  );
};

// In the library the names are links, each in its own span; in the reader they aren't.
it.each([true, false])('cuts a long author line at its end (names are links: %s)', (links) => {
  const author = 'Bob Zimmer, Alice Brown, Carl Young, Dora Winter, Emil Vogel, Frida Unger';
  renderView({ author }, links ? vi.fn() : undefined);
  expectCutAtEnd('Bob');
});

it('cuts a long title at its end', () => {
  const title = 'Emma, or The Very Long Story of a Young Lady of Highbury and Her Many Matches';
  renderView({ title: title.repeat(2) });
  expectCutAtEnd('Emma');
});

it('keeps a short title and author next to the cover', () => {
  renderView({ title: 'Emma', author: 'Bob' });
  for (const line of document.querySelectorAll('.title-author p')) {
    const range = document.createRange();
    range.selectNodeContents(line);
    expect(range.getBoundingClientRect().right).toBeCloseTo(
      line.parentElement!.getBoundingClientRect().right,
      0,
    );
  }
});
