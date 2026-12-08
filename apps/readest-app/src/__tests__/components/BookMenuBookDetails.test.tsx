import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { eventDispatcher } from '@/utils/event';
import { Book } from '@/types/book';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/app/reader/hooks/useBooksManager', () => ({
  default: () => ({ openParallelView: vi.fn() }),
}));

import BookMenu from '@/app/reader/components/sidebar/BookMenu';

const book = { hash: 'book1', title: 'Book', author: 'Author', progress: [1, 10] } as Book;

beforeEach(() => {
  (useSettingsStore.setState as unknown as (state: unknown) => void)({
    settings: DEFAULT_SYSTEM_SETTINGS,
  });
  (useReaderStore.setState as unknown as (state: unknown) => void)({
    bookKeys: ['book1'],
    viewStates: { book1: { viewSettings: {} } },
  });
  (useBookDataStore.setState as unknown as (state: unknown) => void)({
    booksData: {
      book1: { id: 'book1', book, file: null, config: { progress: [42, 317] }, bookDoc: {} },
    },
  });
  useSidebarStore.setState({ sideBarBookKey: 'book1' });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// On a short window the sidebar hides its book card, whose info button is the
// reader's way into Book Details, so the menu offers it instead (#8351).
describe('BookMenu Book Details', () => {
  it('opens Book Details with the live page count and closes the menu', () => {
    const dispatchSync = vi.spyOn(eventDispatcher, 'dispatchSync');
    const setIsDropdownOpen = vi.fn();
    render(<BookMenu showBookDetails setIsDropdownOpen={setIsDropdownOpen} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Book Details' }));

    expect(dispatchSync).toHaveBeenCalledWith(
      'show-book-details',
      expect.objectContaining({ hash: 'book1', progress: [42, 317] }),
    );
    expect(setIsDropdownOpen).toHaveBeenCalledWith(false);
  });

  it('is not offered while the book card shows', () => {
    render(<BookMenu />);
    expect(screen.queryByRole('menuitem', { name: 'Book Details' })).toBeNull();
  });
});
