import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Book } from '@/types/book';

const isEink = vi.hoisted(() => ({ value: true }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: { isEink: isEink.value } } }),
}));
import { useBookTap } from '@/app/library/hooks/useBookTap';

const book = { hash: 'h', format: 'EPUB', title: 'Book' } as Book;

/** What the screen was told, and when the book was opened, after a tap on `tapped`. */
const tap = async (tapped: Book, leaving: boolean) => {
  const calls: unknown[] = [];
  window.__blitzHoldScreen = (hold) => calls.push(hold);
  const openBook = vi.fn(async () => {
    calls.push('open');
    return leaving;
  });
  const { result } = renderHook(() => useBookTap(openBook, vi.fn()));
  await act(async () => {
    result.current.tapBook(tapped);
    await vi.waitFor(() => expect(openBook).toHaveBeenCalled());
  });
  return calls;
};

describe('the library on an e-ink screen while a book opens (#9815)', () => {
  beforeEach(() => {
    isEink.value = true;
  });
  afterEach(() => {
    cleanup();
    delete window.__blitzHoldScreen;
  });

  it('stays once the library is left for the book', async () => {
    expect(await tap(book, true)).toEqual(['open', true]);
  });

  it('is free where the book does not open, as when its download fails', async () => {
    expect(await tap(book, false)).toEqual(['open']);
  });

  it('is free for an audiobook, whose player has no first page', async () => {
    expect(await tap({ ...book, format: 'OPDSAUDIO' }, true)).toEqual(['open']);
  });

  it('is free on other screens', async () => {
    isEink.value = false;
    expect(await tap(book, true)).toEqual(['open']);
  });
});
