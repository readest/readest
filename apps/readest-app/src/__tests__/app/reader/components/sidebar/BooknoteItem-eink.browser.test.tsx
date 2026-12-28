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
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalReadSettings: { customHighlightColors: {} } } }),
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

describe("an annotation's mark in the sidebar", () => {
  it.each([false, true])('shows its icon (e-ink: %s)', (eink) => {
    render(
      <div data-eink={eink ? 'true' : undefined}>
        <BooknoteTimeProvider>
          <ul>
            <BooknoteItem bookKey='hash1-primary' item={highlight} />
          </ul>
        </BooknoteTimeProvider>
      </div>,
    );
    const { color, backgroundColor } = getComputedStyle(screen.getByLabelText('Highlight'));
    expect(color).not.toBe(backgroundColor);
  });
});
