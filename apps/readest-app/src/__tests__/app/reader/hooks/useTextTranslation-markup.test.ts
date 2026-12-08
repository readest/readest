// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';

const translate = vi.hoisted(() => vi.fn(async (texts: string[]) => texts.map(() => 'x')));
const viewSettings = vi.hoisted(() => ({ translationEnabled: true, translationProvider: 'bing' }));
const readerState = vi.hoisted(() => ({
  getViewSettings: () => viewSettings,
  setIsLoading: () => {},
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (selector: (s: typeof readerState) => unknown) => selector(readerState),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: { getBookData: () => null }) => unknown) =>
    selector({ getBookData: () => null }),
}));
vi.mock('@/store/readerProgressStore', () => ({ useBookProgress: () => null }));
vi.mock('@/hooks/useTranslator', () => ({ useTranslator: () => ({ translate }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/services/translators', () => ({
  getTranslators: () => [{ name: 'bing', preservesMarkup: true }],
}));

afterEach(cleanup);

// #8462 with a translator that keeps markup: the note marker makes the paragraph
// formatted, so it is split by the markup chunker rather than the provider.
it('splits a long formatted paragraph between sentences, not at the A. of A. D.', async () => {
  let onIntersect: IntersectionObserverCallback = () => {};
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        onIntersect = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  // The last ". " within the first 1000 characters is the one after "century A".
  const filler = 'The quick brown fox jumps over the lazy dog. '.repeat(17);
  const view = document.createElement('div');
  view.innerHTML = `<p>${filler}There has been greater agreement as to the probability that the third portion of the Hebrew Bible, the Writings, did not attain to full canonicity prior to the end of the first century A. D., though it is not clear whether this occurred at the rabbinic Council of Jamnia (A. D. 90).<a href="#n5" epub:type="noteref"><sup>5</sup></a></p>`;
  const paragraph = view.querySelector('p')!;

  renderHook(() => useTextTranslation('book-1', view));
  onIntersect(
    [{ isIntersecting: true, target: paragraph } as unknown as IntersectionObserverEntry],
    {} as IntersectionObserver,
  );

  await waitFor(() => expect(translate).toHaveBeenCalled());
  expect(translate.mock.calls[0]![0][0]).toBe(filler);
  vi.unstubAllGlobals();
});
