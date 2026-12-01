/**
 * Book details in an RTL UI: the file size ("520.41 kB", formatted en-US) and
 * the identifier are left-to-right text inside right-to-left cells. The size
 * was reordered to "kB 520.41", and a long identifier was cut from its start.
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

const renderView = () =>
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
          } as Book
        }
        metadata={{ identifier: IDENTIFIER } as BookMetadata}
        fileSize={532_900}
        onDelete={vi.fn()}
        onDeleteCloudBackup={vi.fn()}
        onDeleteLocalCopy={vi.fn()}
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
