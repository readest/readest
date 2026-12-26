import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';
import type { Book, BooksGroup } from '@/types/book';

vi.mock('@tauri-apps/api/menu', () => ({ Menu: { new: vi.fn() }, MenuItem: { new: vi.fn() } }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(), openUrl: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook: vi.fn() }) }));
vi.mock('@/components/BookCover', () => ({ default: () => null }));

const { default: BookshelfItem } = await import('@/app/library/components/BookshelfItem');
await import('@/styles/globals.css');

afterEach(cleanup);

const book = (hash: string, title: string): Book => ({
  hash,
  title,
  author: 'Author',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
  progress: [12, 300],
});

const group: BooksGroup = {
  id: 'literature',
  name: 'Literature',
  displayName: 'Literature',
  books: [book('a', 'Emma'), book('b', 'Demian')],
  updatedAt: 1,
};

// #8867 starts phone book cards at the top of their grid row, so a two-line
// title or a progress row grows the card downward. A group card in the same
// row has to start at the top too, or its cover and name sit lower.
describe('a group card in a phone grid', () => {
  it('keeps its cover and name level with a book beside it', async () => {
    await page.viewport(390, 844);
    render(
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 110px)' }}>
        {[group, book('c', 'The Age of Reason Begins'), book('d', 'Emma')].map((item) => (
          <BookshelfItem
            key={'hash' in item ? item.hash : item.id}
            mode='grid'
            item={item}
            coverFit='crop'
            isSelectMode={false}
            itemSelected={false}
            transferProgress={null}
            setLoading={vi.fn()}
            toggleSelection={vi.fn()}
            handleGroupBooks={vi.fn()}
            handleBookUpload={vi.fn()}
            handleBookDownload={vi.fn()}
            handleBookDelete={vi.fn()}
            handleSetSelectMode={vi.fn()}
            handleShowDetailsBook={vi.fn()}
            handleLibraryNavigation={vi.fn()}
            handleUpdateReadingStatus={vi.fn()}
            showTimeRemaining={false}
          />
        ))}
      </div>,
    );
    const top = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().top;
    const titleTop = (name: string) =>
      screen.getByRole('heading', { name }).getBoundingClientRect().top;

    expect(titleTop('The Age of Reason Begins')).toBeGreaterThan(top('.bookitem-main'));
    expect(screen.getByRole('heading', { name: 'The Age of Reason Begins' }).offsetHeight).toBe(
      2 * screen.getByRole('heading', { name: 'Emma' }).offsetHeight,
    );
    expect(top('.groupitem-main')).toBe(top('.bookitem-main'));
    expect(titleTop('Literature')).toBe(titleTop('The Age of Reason Begins'));
  });
});
