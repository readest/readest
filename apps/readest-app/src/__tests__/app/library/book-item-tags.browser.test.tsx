import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';
import TaggingModal from '@/app/library/components/TaggingModal';
import alice from '../../fixtures/data/alice-annotations.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
await import('@/styles/globals.css');
afterEach(cleanup);

const book: Book = {
  hash: 'tagged',
  title: 'Tagged',
  author: 'Author',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
  tags: ['Fiction', 'Sci-Fi'],
};
const props = {
  mode: 'list' as const,
  coverFit: 'crop' as const,
  isSelectMode: false,
  bookSelected: false,
  transferProgress: null,
  handleBookUpload: vi.fn(),
  handleBookDownload: vi.fn(),
  showBookDetailsModal: vi.fn(),
  showTimeRemaining: false,
};
const left = (el: Element) => el.getBoundingClientRect().left;
const renderRow = (item: Book) => {
  render(
    <div style={{ width: 360 }}>
      <BookItem {...props} book={item} />
    </div>,
  );
  const tags = screen.getByLabelText('Tags');
  return { title: screen.getByRole('heading', { name: 'Tagged' }), chip: tags.firstElementChild! };
};

describe('book tags in a list row', () => {
  // A book with nothing to show still renders an empty progress element, and a
  // book with no progress or status renders none at all; neither may push the
  // tags away from the row's start.
  for (const [name, item] of [
    ['no progress', book],
    ['an empty progress', { ...book, readingStatus: 'unread' as const }],
  ] as const) {
    it(`starts the tags at the row's start with ${name}`, () => {
      const { title, chip } = renderRow(item);
      expect(left(chip)).toBeCloseTo(left(title), 1);
    });
  }

  it('keeps a gap between the progress and the tags', () => {
    const { chip } = renderRow({ ...book, progress: [5, 10] });
    const progress = screen.getByRole('status');
    expect(left(chip) - progress.getBoundingClientRect().right).toBeCloseTo(6, 1);
  });
});

const renderTags = (tags = [alice.book.author]) => {
  const close = vi.fn();
  const item = { ...book, ...alice.book, format: book.format, tags };
  render(
    <TaggingModal
      libraryBooks={[item]}
      bookHashes={[item.hash]}
      onCancel={close}
      onConfirm={close}
    />,
  );
  return close;
};

it.each(['Enter', 'Escape'])('keeps %s in a search inside the dialog', (key) => {
  const close = renderTags();
  fireEvent.click(screen.getByText('Remove All Tags'));
  const input = screen.getByPlaceholderText<HTMLInputElement>('Search or create a tag');
  fireEvent.change(input, { target: { value: 'Favorites' } });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(screen.queryByLabelText('Favorites')).toBeNull();
  fireEvent.keyDown(input, { key });
  expect(input.value).toBe('');
  const tag = screen.queryByLabelText('Favorites');
  if (key === 'Enter') expect(tag?.getAttribute('aria-checked')).toBe('true');
  else expect(tag).toBeNull();
  // Held down, the key doesn't go on to confirm or cancel.
  fireEvent.keyDown(input, { key, repeat: true });
  expect(close).not.toHaveBeenCalled();
  // With nothing typed, the key is the dialog's again.
  fireEvent.keyDown(input, { key });
  expect(close).toHaveBeenCalledTimes(1);
});

it('shows long tag names in full', () => {
  const name = 'Contemporary poetry from the Pacific Northwest and the islands beyond it';
  renderTags([name]);
  const text = screen.getByText(name).parentElement!;
  expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
  expect(text.getBoundingClientRect().height).toBeGreaterThan(30);
});

it.each([12, 0])('stays in place while a search shortens a list of %i', (count) => {
  renderTags(alice.annotations.flatMap(({ text }) => text.split(/\s+/)).slice(0, count));
  const input = screen.getByPlaceholderText('Search or create a tag');
  const place = () => {
    const { top, bottom } = input.closest('.modal-box')!.getBoundingClientRect();
    return [top, bottom];
  };
  const before = place();
  fireEvent.change(input, { target: { value: 'zzz' } });
  expect(screen.queryAllByRole('checkbox')).toEqual([]);
  expect(place()).toEqual(before);
});

it('keeps Confirm visible when scrolling the tag list', () => {
  renderTags(alice.annotations.flatMap(({ text }) => text.split(/\s+/)).slice(0, 80));
  const list = document.querySelector('.tags-list')!;
  const confirm = screen.getByRole('button', { name: 'Confirm' });
  const bottom = confirm.getBoundingClientRect().bottom;
  expect(bottom).toBeLessThanOrEqual(innerHeight);
  list.scrollTop = list.scrollHeight;
  expect(list.scrollTop).toBeGreaterThan(0);
  expect(confirm.getBoundingClientRect().bottom).toBe(bottom);
});
