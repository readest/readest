// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Book } from '@/types/book';

const setLibrary = vi.fn();
const saveLibraryBooks = vi.fn();

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => ({ current: null }) }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { saveLibraryBooks } }) }));
vi.mock('@/store/libraryStore', () => ({ useLibraryStore: () => ({ setLibrary }) }));

import TaggingModal from '@/app/library/components/TaggingModal';

const book = (hash: string, tags?: string[]): Book => ({
  hash,
  title: hash,
  author: '',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
  tags,
});

let books: Book[];
const onCancel = vi.fn();
const onConfirm = vi.fn();

beforeEach(() => {
  books = [book('a', ['Classic', 'Sci-Fi']), book('b', ['Classic']), book('c', ['Horror'])];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

const renderModal = (bookHashes = ['a', 'b']) =>
  render(
    <TaggingModal
      libraryBooks={books}
      bookHashes={bookHashes}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />,
  );

const tag = (name: string) => screen.getByRole('checkbox', { name });
const confirm = () => screen.getByText('Confirm').closest('button') as HTMLButtonElement;
const search = () => screen.getByPlaceholderText('Search or create a tag');
const type = (value: string) => fireEvent.change(search(), { target: { value } });
const press = (key: string) => fireEvent.keyDown(search(), { key });
const listed = () => screen.getAllByRole('checkbox').map((el) => el.getAttribute('aria-label'));
const sections = () =>
  screen
    .getAllByRole('heading', { level: 3 })
    .map((el) => [
      el.textContent,
      ...[...el.closest('section')!.querySelectorAll('[role=checkbox]')].map((tag) =>
        tag.getAttribute('aria-label'),
      ),
    ]);
const savedBooks = () => setLibrary.mock.calls[0]![0] as Book[];

describe('TaggingModal', () => {
  it('lists every tag in the library with its state for the selected books', () => {
    renderModal();
    expect(sections()).toEqual([
      ['Current Tags', 'Classic', 'Sci-Fi'],
      ['Other Tags', 'Horror'],
    ]);
    expect(tag('Classic').getAttribute('aria-checked')).toBe('true');
    expect(tag('Sci-Fi').getAttribute('aria-checked')).toBe('mixed');
    expect(tag('Horror').getAttribute('aria-checked')).toBe('false');
  });

  it('reads the tags of a selected book once to set all the checkboxes', () => {
    const readTags = vi.fn(() => ['Classic', 'Sci-Fi']);
    Object.defineProperty(books[0], 'tags', { get: readTags });
    renderModal();
    // One read lists the library's tags, the other counts them in the selection.
    expect(readTags).toHaveBeenCalledTimes(2);
  });

  it('changes the tags of the selected books on confirm', () => {
    renderModal();
    fireEvent.click(tag('Classic'));
    fireEvent.click(tag('Horror'));
    expect(tag('Classic').getAttribute('aria-checked')).toBe('false');
    fireEvent.click(confirm());

    expect(savedBooks().map((b) => b.tags)).toEqual([['Sci-Fi', 'Horror'], ['Horror'], ['Horror']]);
    expect(saveLibraryBooks).toHaveBeenCalledWith(savedBooks());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('creates a tag that no search finds, checked for the selection', () => {
    renderModal();
    type(' Favorites ');
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    fireEvent.click(screen.getByText('Create New Tag'));

    expect(tag('Favorites').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(confirm());
    expect(savedBooks().map((b) => b.tags)).toEqual([
      ['Classic', 'Sci-Fi', 'Favorites'],
      ['Classic', 'Favorites'],
      ['Horror'],
    ]);
  });

  it('finds tags in any case, those that start with the search first', () => {
    books.push(book('d', ['Dark Classic', 'classics', 'Class']));
    renderModal();
    type('CLASS');
    expect(listed()).toEqual(['Class', 'Classic', 'classics', 'Dark Classic']);
    expect(screen.getByText('Create New Tag')).toBeTruthy();
    // A tag that exists isn't offered again.
    type('Class');
    expect(screen.queryByText('Create New Tag')).toBeNull();
  });

  it('shows a tag picked from a search where it can be seen', () => {
    renderModal(['c']);
    type('sci');
    fireEvent.click(tag('Sci-Fi'));
    expect((search() as HTMLInputElement).value).toBe('');
    expect(sections()).toEqual([
      ['Current Tags', 'Sci-Fi', 'Horror'],
      ['Other Tags', 'Classic'],
    ]);
    expect(tag('Sci-Fi').getAttribute('aria-checked')).toBe('true');
  });

  it('picks the first match on Enter, and creates a tag only without one', () => {
    renderModal(['c']);
    type('cla');
    press('Enter');
    expect(tag('Classic').getAttribute('aria-checked')).toBe('true');
    type('New');
    press('Enter');
    expect(tag('New').getAttribute('aria-checked')).toBe('true');
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(confirm());
    expect(savedBooks()[2]!.tags).toEqual(['Horror', 'New', 'Classic']);
  });

  it('lists the tags added last before the others, as long as they exist', () => {
    renderModal(['c']);
    fireEvent.click(tag('Sci-Fi'));
    fireEvent.click(tag('Horror'));
    fireEvent.click(confirm());
    cleanup();

    // Horror was taken off, not added.
    books = [book('a', ['Classic', 'Sci-Fi']), book('b', ['Horror']), book('c')];
    renderModal(['c']);
    expect(sections()).toEqual([
      ['Recent', 'Sci-Fi'],
      ['Other Tags', 'Classic', 'Horror'],
    ]);
    fireEvent.click(tag('Classic'));
    fireEvent.click(confirm());
    cleanup();

    renderModal(['c']);
    expect(sections()[0]).toEqual(['Recent', 'Classic', 'Sci-Fi']);
    cleanup();

    books = [book('b', ['Horror', 'Classic']), book('c')];
    renderModal(['c']);
    expect(sections()[0]).toEqual(['Recent', 'Classic']);
  });

  it('takes the tag typed in full before a longer one picked earlier', () => {
    books.push(book('d', ['Classic Horror']));
    renderModal(['c']);
    type('classic h');
    press('Enter');
    type('classic');
    expect(listed()).toEqual(['Classic', 'Classic Horror']);
    press('Enter');
    expect(tag('Classic').getAttribute('aria-checked')).toBe('true');
    expect(tag('Classic Horror').getAttribute('aria-checked')).toBe('true');
  });

  it('keeps five recent tags', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    books = [book('a', names), book('b')];
    for (const name of names) {
      renderModal(['b']);
      fireEvent.click(tag(name));
      fireEvent.click(confirm());
      cleanup();
    }
    renderModal(['b']);
    expect(sections()[0]).toEqual(['Recent', 'G', 'F', 'E', 'D', 'C']);
  });

  it('shows a plain list when no tag is in use or recent', () => {
    books = [book('a', ['Classic', 'Sci-Fi']), book('b')];
    renderModal(['b']);
    expect(screen.queryAllByRole('heading', { level: 3 })).toEqual([]);
    expect(listed()).toEqual(['Classic', 'Sci-Fi']);
  });

  it('offers no way to delete a tag from the whole library', () => {
    books.push(book('d', ['Classic']));
    renderModal();
    expect(screen.queryByLabelText('Delete Tag')).toBeNull();
    fireEvent.click(tag('Classic'));
    fireEvent.click(confirm());
    // Unchecking only reaches the selection; unselected books keep the tag.
    expect(savedBooks()[3]).toBe(books[3]);
    expect(savedBooks()[3]!.tags).toEqual(['Classic']);
  });

  it('removes all tags from the selected books', () => {
    renderModal();
    fireEvent.click(screen.getByText('Remove All Tags'));
    fireEvent.click(confirm());
    expect(savedBooks().map((b) => b.tags)).toEqual([[], [], ['Horror']]);
  });

  it('keeps confirm disabled until something changes, and cancel saves nothing', () => {
    renderModal();
    expect(confirm().disabled).toBe(true);
    fireEvent.click(tag('Horror'));
    expect(confirm().disabled).toBe(false);
    fireEvent.click(screen.getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(setLibrary).not.toHaveBeenCalled();
  });
});
