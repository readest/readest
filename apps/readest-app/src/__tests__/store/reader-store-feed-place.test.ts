import { expect, test } from 'vitest';
import * as CFI from 'foliate-js/epubcfi.js';
import type { BookDoc } from '@/libs/document';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import { slotForArticleId } from '@/services/rss/feedManifest';
import { useBookDataStore, type BookData } from '@/store/bookDataStore';
import { clearBookProgress } from '@/store/readerProgressStore';
import { useReaderStore, type ViewState } from '@/store/readerStore';

const article = (guid: string) => {
  const slot = slotForArticleId(guid);
  return { id: String(slot), cfi: CFI.fake.fromIndex(slot) };
};
const monday = article('monday');
const tuesday = article('tuesday');
const page = (path: string) => monday.cfi.replace(')', `!/4,${path})`);

const show = (location: string, key = 'feed-1') =>
  useReaderStore
    .getState()
    .setProgress(
      key,
      location,
      {} as never,
      undefined,
      { current: 0, total: 1 } as never,
      { current: 0, next: 1, total: 9 } as never,
      {} as never,
      {} as Range,
      0,
    );
const stored = () => useBookDataStore.getState().getConfig('feed-1')!.location;

const openAt = (location: string) => {
  ['feed-1', 'feed-2'].forEach(clearBookProgress);
  const book = { hash: 'feed', url: buildFeedBookUrl('https://example.org/feed.xml') };
  const bookDoc = { sections: [monday] } as unknown as BookDoc;
  const pane = (key: string, isPrimary: boolean) => ({ key, isPrimary }) as ViewState;
  useBookDataStore.setState({
    booksData: { feed: { id: 'feed', book, bookDoc, config: { location } } as BookData },
  });
  useReaderStore.setState({
    viewStates: { 'feed-1': pane('feed-1', true), 'feed-2': pane('feed-2', false) },
  });
  return bookDoc;
};

// The view also reports its page when articles go in behind it or a picture loads.
test('a position in a feed article this device can’t get stays until a page is turned (#9348)', () => {
  const bookDoc = openAt(tuesday.cfi);
  show(page('/2,/4'));
  expect(stored()).toBe(tuesday.cfi);
  show(page('/2,/6'));
  expect(stored()).toBe(tuesday.cfi);
  // Its article came in, and the view hasn't gone there yet.
  bookDoc.sections.push(tuesday as never);
  show(page('/2,/7'));
  expect(stored()).toBe(tuesday.cfi);
  show(page('/6,/8'));
  expect(stored()).toBe(page('/6,/8'));

  // A position on the page itself needs no keeping.
  useBookDataStore.getState().setConfig('feed-1', { location: page('/7,/8') });
  show(page('/6,/9'));
  expect(stored()).toBe(page('/6,/9'));
});

test.each([
  ['before its article is here', []],
  ['before the view goes to its article', [tuesday]],
])('it stays when the pane that saves for the book is closed %s', (_when, arrived) => {
  const bookDoc = openAt(tuesday.cfi);
  show(page('/2,/4'));
  show(page('/2,/4'), 'feed-2');
  bookDoc.sections.push(...(arrived as never[]));
  useReaderStore.getState().clearViewState('feed-1');
  expect(useBookDataStore.getState().getConfig('feed-2')!.location).toBe(tuesday.cfi);
  show(page('/6,/8'), 'feed-2');
  expect(useBookDataStore.getState().getConfig('feed-2')!.location).toBe(page('/6,/8'));
});

test('the page of the pane left open is saved when the closed one was at the position', () => {
  openAt(monday.cfi);
  show(page('/2,/4'));
  show(page('/6,/8'), 'feed-2');
  useReaderStore.getState().clearViewState('feed-1');
  expect(useBookDataStore.getState().getConfig('feed-2')!.location).toBe(page('/6,/8'));
});
