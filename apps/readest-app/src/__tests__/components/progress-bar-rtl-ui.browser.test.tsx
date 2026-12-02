/**
 * The reader's corner readout is book chrome: it always laid out left to right,
 * since the reader never set `dir` on it. With the UI language now setting
 * `dir='rtl'` on <html>, it inherited RTL: the flex row swapped ends and the
 * bidi algorithm reordered "3 / 5" into "5 / 3".
 */

import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import ProgressBar from '@/app/reader/components/ProgressBar';
import { DEFAULT_BOOK_LAYOUT, DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { BookProgress, ViewSettings } from '@/types/book';
import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: false } }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalReadSettings: {} } }),
}));

const { select } = vi.hoisted(() => ({
  select:
    <S,>(state: S) =>
    <R,>(selector?: (s: S) => R) =>
      selector ? selector(state) : state,
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: select({ isDarkMode: false, isIPhoneDuo: false }),
}));
const viewSettings = {
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_VIEW_CONFIG,
  marginBottomPx: 44,
  scrolled: false,
  vertical: false,
  rtl: false,
  showFooter: true,
  showProgressInfo: true,
  showCurrentTime: true,
} as ViewSettings;
vi.mock('@/store/readerStore', () => ({
  useReaderStore: select({
    getView: () => ({
      renderer: { page: 1, pages: 4, getContents: () => [] },
      getSectionFractions: () => [],
    }),
    getViewSettings: () => viewSettings,
  }),
}));
vi.mock('@/store/readerProgressStore', () => {
  const progress = {
    section: { current: 2, total: 5 },
    pageinfo: { current: 2, total: 5 },
    timeinfo: { section: 0, total: 0 },
  } as BookProgress;
  return {
    useBookProgress: () => progress,
    getBookProgress: () => progress,
    usePagePreview: () => null,
  };
});
vi.mock('@/store/bookDataStore', async () => {
  const state = { getBookData: () => ({ isFixedLayout: false }), getConfig: () => null };
  return bookDataStoreHooks((selector?: (store: typeof state) => unknown) =>
    selector ? selector(state) : state,
  );
});
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({ useMedianPageDurationSecs: () => null }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

beforeEach(() => {
  // What Providers sets for an Arabic UI.
  document.documentElement.dir = 'rtl';
  document.documentElement.classList.add('ui-rtl');
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
  document.documentElement.classList.remove('ui-rtl');
});

const charX = (node: Text, index: number) => {
  const range = document.createRange();
  range.setStart(node, index);
  range.setEnd(node, index + 1);
  return range.getBoundingClientRect().left;
};

it('keeps the corner readout left to right in an RTL UI, as on main', async () => {
  await page.viewport(800, 400);
  const { container } = render(
    <div className='relative h-screen w-full'>
      <ProgressBar bookKey='book-1' horizontalGap={5} contentInsets={insets} gridInsets={insets} />
    </div>,
  );

  const label = container.querySelector('.progress-info-label') as HTMLElement;
  const text = label.firstChild as Text;
  expect(text.data).toBe('3 / 5');
  // The page being read is drawn before the total.
  expect(charX(text, 0)).toBeLessThan(charX(text, text.data.length - 1));

  // The readout keeps the strip's right end; the clock keeps the left.
  const strip = container.querySelector('.progress-strip')!.getBoundingClientRect();
  const readout = container.querySelector('.progress-readout')!.getBoundingClientRect();
  const clock = container.querySelector('.status-bar')!.getBoundingClientRect();
  expect(readout.right).toBeGreaterThan(strip.left + strip.width / 2);
  expect(clock.right).toBeLessThan(readout.left);
});
