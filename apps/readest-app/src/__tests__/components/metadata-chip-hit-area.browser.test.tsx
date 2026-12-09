/**
 * Book Details' author, subject and tag chips open the library's group for
 * their value. They are drawn 24px tall, under the 32px minimum hit target in
 * DESIGN.md, so each chip's hit area reaches past its outline, without taking
 * a tap meant for the chip on the next row.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
vi.mock('@/utils/open', () => ({ openExternalUrl: vi.fn() }));
vi.mock('@/components/BookCover', () => ({ __esModule: true, default: () => null }));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

afterEach(() => cleanup());

const AUTHORS = ['Terry Pratchett', 'Neil Gaiman'];
const SUBJECTS = ['Fantasy', 'Humor', 'Apocalypse'];
const TAGS = ['to read', 'favorites', 'signed copy', 'book club', 'library', 'gift', 'audio'];

it('gives every clickable chip a 32px hit area that stays off its neighbors', () => {
  const book = {
    hash: 'abc123',
    title: 'Good Omens',
    author: 'Terry Pratchett, Neil Gaiman',
    format: 'EPUB',
    tags: TAGS,
    createdAt: 0,
    updatedAt: 0,
  } as unknown as Book;
  const metadata = {
    title: 'Good Omens',
    author: AUTHORS.map((name) => ({ name })),
    subject: SUBJECTS,
  } as unknown as BookMetadata;
  render(
    <div style={{ width: 340 }}>
      <DropdownProvider>
        <BookDetailView
          book={book}
          metadata={metadata}
          fileSize={1024}
          onDelete={vi.fn()}
          onDeleteCloudBackup={vi.fn()}
          onDeleteLocalCopy={vi.fn()}
          onMetadataValueClick={vi.fn()}
        />
      </DropdownProvider>
    </div>,
  );

  const chips = [...AUTHORS, ...SUBJECTS, ...TAGS].map((name) =>
    screen.getByRole('button', { name }),
  );
  // the tags wrap, so some chips have a chip above or below them
  expect(new Set(chips.map((chip) => chip.getBoundingClientRect().top)).size).toBeGreaterThan(3);

  const hitAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('button');
  const measured = chips.map((chip) => {
    const box = chip.getBoundingClientRect();
    const x = box.left + box.width / 2;
    let hit = 0;
    let stolen = 0;
    for (let y = Math.floor(box.top) - 12; y < box.bottom + 12; y += 1) {
      const target = hitAt(x, y + 0.5);
      if (target === chip) hit += 1;
      else if (y >= box.top && y < box.bottom) stolen += 1;
    }
    return `${chip.textContent}: ${hit >= 32 && stolen === 0 ? 'ok' : `${hit}px, ${stolen}px stolen`}`;
  });
  expect(measured).toEqual(chips.map((chip) => `${chip.textContent}: ok`));
});
