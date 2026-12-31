import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { eventDispatcher } from '@/utils/event';

const { isMissingInGrimmory } = vi.hoisted(() => ({ isMissingInGrimmory: vi.fn() }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/app/reader/hooks/useBooksManager', () => ({
  default: () => ({ openParallelView: vi.fn() }),
}));
vi.mock('@/services/grimmory/bookMatch', () => ({ isMissingInGrimmory }));

import BookMenu from '@/app/reader/components/sidebar/BookMenu';

const show = (over: object = {}) => {
  const grimmory = { enabled: true, serverUrl: 'http://g', username: 'u', password: 'p', ...over };
  useSettingsStore.setState({ settings: { ...DEFAULT_SYSTEM_SETTINGS, grimmory } } as never);
  render(<BookMenu />);
  const menu = screen.queryByRole('menuitem', { name: 'Grimmory Sync' });
  if (menu) fireEvent.click(menu);
  return screen.queryByRole('menuitem', { name: 'Upload Book' });
};

beforeEach(() => {
  isMissingInGrimmory.mockReset().mockReturnValue(true);
  useReaderStore.setState({
    bookKeys: ['h-1'],
    viewStates: { 'h-1': { viewSettings: {} } },
  } as never);
  const book = { hash: 'h', title: 'Book', author: 'Author' };
  useBookDataStore.setState({
    booksData: { h: { id: 'h', book, file: new File([], 'a'), config: {}, bookDoc: {} } },
  } as never);
  useSidebarStore.setState({ sideBarBookKey: 'h-1' });
});
afterEach(cleanup);

it('offers to upload a book Grimmory does not have, whatever is synced (#10186)', () => {
  const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
  const item = show({ syncProgress: false });
  expect(item).toBeTruthy();
  fireEvent.click(item!);
  expect(isMissingInGrimmory).toHaveBeenCalledWith('http://g|u', 'h');
  expect(dispatch).toHaveBeenCalledWith('grimmory-upload-book', { bookKey: 'h-1' });
});

it('does not offer it for a feed, which has no file', () => {
  useBookDataStore.setState(({ booksData }) => ({
    booksData: { h: { ...booksData['h']!, file: null } },
  }));
  expect(show({ syncProgress: true })).toBeNull();
});

it('does not offer it for a book that is there, or without Grimmory', () => {
  expect(show({ enabled: false })).toBeNull();
  cleanup();
  isMissingInGrimmory.mockReturnValue(false);
  expect(show({ syncProgress: true })).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Push Progress' })).toBeTruthy();
});
