// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { BookshelfDragDrop } from '@/app/library/components/BookshelfDragDrop';
import { createBookshelf } from '@/services/bookshelves/definitions';
import type { BookshelfSort } from '@/types/bookshelf';
import type { Book } from '@/types/book';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));

// A non-passive `touchmove` listener on the window makes iOS wait for the page's
// JavaScript before it starts any scroll (#8490). Track the ones still attached.
let blocking: Set<EventListenerOrEventListenerObject>;
const isBlocking = (type: string, options?: boolean | AddEventListenerOptions) =>
  type === 'touchmove' && typeof options === 'object' && options.passive === false;

beforeEach(() => {
  blocking = new Set();
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    if (isBlocking(type, options)) blocking.add(listener);
    add(type, listener, options);
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (String(type) === 'touchmove') blocking.delete(listener);
    remove(type, listener, options);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const books = ['Alpha', 'Beta'].map(
  (title, index): Book => ({
    hash: `${index}`,
    title,
    author: 'Writer',
    format: 'EPUB',
    updatedAt: index,
    createdAt: index,
  }),
);
const shelf = (by: BookshelfSort['by']) => ({
  definition: {
    ...createBookshelf('', 'default'),
    layout: 'grid' as const,
    sort: { by, ascending: true, thenBy: 'none' as const, thenAscending: true },
  },
  items: books,
});
const shelves = (by: BookshelfSort['by'], disabled = false) => (
  <BookshelfDragDrop sections={[shelf(by)]} groupBy='group' disabled={disabled} onDrop={vi.fn()}>
    <div />
  </BookshelfDragDrop>
);

describe('bookshelf touch scrolling (#8490)', () => {
  it('leaves no scroll-blocking touchmove listener when no shelf is in custom order', () => {
    render(shelves('title'));
    expect(blocking.size).toBe(0);
  });

  it('leaves none while dragging is turned off, as in select mode', () => {
    render(shelves('custom', true));
    expect(blocking.size).toBe(0);
  });

  it('keeps it on a custom-order shelf, where long-press drag must stop the scroll', () => {
    render(shelves('custom'));
    expect(blocking.size).toBe(1);
  });

  it('removes it once the shelf leaves custom order', () => {
    const { rerender } = render(shelves('custom'));
    rerender(shelves('title'));
    expect(blocking.size).toBe(0);
  });
});
