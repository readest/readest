import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import BooknoteItem from '@/app/reader/components/sidebar/BooknoteItem';
import { BooknoteTimeProvider } from '@/app/reader/components/sidebar/BooknoteTime';
import type { BookNote } from '@/types/book';

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: false, isIOSApp: false } }),
}));
const viewSettings = vi.hoisted(() => ({ isEink: false, isColorEink: false }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {
      globalReadSettings: { customHighlightColors: { yellow: '#facc15' } },
      globalViewSettings: viewSettings,
    },
  }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getConfig: () => ({ booknotes: [] }) })),
}));
dayjs.extend(relativeTime);
await import('@/styles/globals.css');
afterEach(cleanup);

const highlight: BookNote = {
  id: 'n',
  type: 'annotation',
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
  text: 'highlighted words',
  style: 'highlight',
  color: 'yellow',
  note: '',
  createdAt: 1000,
  updatedAt: 1000,
};

const mark = (eink: boolean, color: boolean, item = highlight) => {
  Object.assign(viewSettings, { isEink: eink, isColorEink: color });
  render(
    <div data-eink={eink ? 'true' : undefined}>
      <BooknoteTimeProvider>
        <ul>
          <BooknoteItem bookKey='hash1-primary' item={item} />
        </ul>
      </BooknoteTimeProvider>
    </div>,
  );
  return getComputedStyle(screen.getByLabelText(/Highlight|Note|Bookmark/));
};

describe("an annotation's mark in the sidebar", () => {
  it.each([
    [false, false],
    [true, false],
    [true, true],
  ])('shows its icon (e-ink: %s, color: %s)', (eink, color) => {
    const { color: icon, backgroundColor } = mark(eink, color);
    expect(icon).not.toBe(backgroundColor);
  });

  it('has the color of the highlight on a color e-ink screen only', () => {
    const yellow = 'rgb(250, 204, 21)';
    expect(mark(true, true).backgroundColor).toBe(yellow);
    cleanup();
    expect(mark(true, true, { ...highlight, note: 'a note' }).backgroundColor).toBe(yellow);
    cleanup();
    expect(mark(true, false).backgroundColor).not.toBe(yellow);
    cleanup();
    expect(mark(false, true).backgroundColor).not.toBe(yellow);
  });

  // The green is dark by its brightness, but black reads better on it (9.6 to 1, white 2.2).
  it.each([
    ['#1e3a8a', 'rgb(30, 58, 138)', 'rgb(255, 255, 255)'],
    ['#00cc00', 'rgb(0, 204, 0)', 'rgb(0, 0, 0)'],
  ])('draws the icon in what can be read on %s', (highlightColor, background, icon) => {
    const { color, backgroundColor } = mark(true, true, { ...highlight, color: highlightColor });
    expect(backgroundColor).toBe(background);
    expect(color).toBe(icon);
  });

  it('stays in ink for a bookmark, which has no color', () => {
    const bookmark: BookNote = {
      ...highlight,
      type: 'bookmark',
      style: undefined,
      color: undefined,
    };
    const ink = mark(true, false, bookmark).backgroundColor;
    cleanup();
    expect(mark(true, true, bookmark).backgroundColor).toBe(ink);
  });
});
