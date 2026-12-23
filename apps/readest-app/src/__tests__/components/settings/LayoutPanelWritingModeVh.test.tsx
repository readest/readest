// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';

import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_BOOK_STYLE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_SCREEN_CONFIG,
} from '@/services/constants';
import type { ViewSettings } from '@/types/book';

/**
 * A vertical section resolves vh against the page height after the margins
 * (#8734). Switching Writing Mode between Default and Horizontal restyles the
 * open section without reloading it, so its vh basis must follow the new
 * direction there too.
 */

const viewSettings = {
  ...DEFAULT_BOOK_FONT,
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_LANGUAGE,
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_VIEW_CONFIG,
  ...DEFAULT_TTS_CONFIG,
  ...DEFAULT_TRANSLATOR_CONFIG,
  ...DEFAULT_ANNOTATOR_CONFIG,
  ...DEFAULT_SCREEN_CONFIG,
  writingMode: 'auto',
} as ViewSettings;

// Stands in for the section document; it needs a window for getComputedStyle.
const doc = document;
doc.documentElement.style.setProperty(
  '--readest-vh',
  'calc(var(--available-height, 800) * 0.01px)',
);
const view = {
  clientWidth: 1200,
  clientHeight: 800,
  book: {} as { dir?: string },
  renderer: {
    setStyles: vi.fn(),
    setAttribute: vi.fn(),
    getContents: () => [{ doc, index: 0 }],
  },
};

const recreateViewer = vi.hoisted(() => vi.fn());

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobileApp: false } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResetSettings', () => ({ useResetViewSettings: () => vi.fn() }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => view,
    getViewSettings: () => viewSettings,
    getGridInsets: () => null,
    setViewSettings: vi.fn(),
    recreateViewer,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({ useBookDataStore: () => ({ getBookData: () => null }) }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: viewSettings } }),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn(() => Promise.resolve()) }));

import LayoutPanel from '@/components/settings/LayoutPanel';

beforeEach(() => {
  viewSettings.writingMode = 'auto';
  view.book = {};
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('LayoutPanel writing mode', () => {
  it('moves an open vertical section onto the reading-view vh when it turns horizontal', async () => {
    const { getByTitle } = render(<LayoutPanel bookKey='book-1' onRegisterReset={() => {}} />);
    // What the new reader styles do to the section's text.
    view.renderer.setStyles.mockImplementation(() => {
      doc.body.style.writingMode = 'horizontal-tb';
    });
    fireEvent.click(getByTitle('Horizontal Direction'));
    await waitFor(() => expect(view.renderer.setStyles).toHaveBeenCalled());
    await waitFor(() =>
      expect(doc.documentElement.style.getPropertyValue('--readest-vh')).toBe('8px'),
    );
  });

  // The renderer reads the book's direction only as it opens, so a manga or a
  // vertical novel kept its right to left pages until it was reopened (#9237).
  it.each([
    ['auto', 'rtl', 'Horizontal Direction', 1],
    // Only the file says which direction Default is.
    ['horizontal-tb', 'ltr', 'Default', 1],
    ['auto', undefined, 'Horizontal Direction', 0],
  ] as const)('from %s in a %s book, %s reopens it %i times', async (mode, dir, pick, times) => {
    viewSettings.writingMode = mode;
    view.book.dir = dir;
    const { getByTitle } = render(<LayoutPanel bookKey='book-1' onRegisterReset={() => {}} />);
    fireEvent.click(getByTitle(pick));
    await waitFor(() => expect(view.renderer.setStyles).toHaveBeenCalled());
    await Promise.resolve();
    expect(recreateViewer).toHaveBeenCalledTimes(times);
  });
});
