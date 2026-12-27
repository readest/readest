import { expect, test } from 'vitest';
import * as CFI from 'foliate-js/epubcfi.js';
import type { BookDoc } from '@/libs/document';
import { buildFeedBookUrl } from '@/services/rss/feedBookUrl';
import { slotForArticleId } from '@/services/rss/feedManifest';
import { useBookDataStore, type BookData } from '@/store/bookDataStore';
import { useReaderStore, type ViewState } from '@/store/readerStore';

const article = (guid: string) => {
  const slot = slotForArticleId(guid);
  return { id: String(slot), cfi: CFI.fake.fromIndex(slot) };
};
const monday = article('monday');
const tuesday = article('tuesday');
const page = (path: string) => monday.cfi.replace(')', `!/4,${path})`);

const show = (location: string) =>
  useReaderStore
    .getState()
    .setProgress(
      'feed-1',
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

// The view also reports its page when articles go in behind it or a picture loads.
test('a position in a feed article this device can’t get stays until a page is turned (#9348)', () => {
  const book = { hash: 'feed', url: buildFeedBookUrl('https://example.org/feed.xml') };
  const bookDoc = { sections: [monday] } as unknown as BookDoc;
  useBookDataStore.setState({
    booksData: {
      feed: { id: 'feed', book, bookDoc, config: { location: tuesday.cfi } } as BookData,
    },
  });
  useReaderStore.setState({
    viewStates: { 'feed-1': { key: 'feed-1', isPrimary: true } as ViewState },
  });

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
