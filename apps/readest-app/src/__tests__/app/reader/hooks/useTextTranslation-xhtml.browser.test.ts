import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

// #8721: DeepL's HTML-encoded plain-text reply is decoded before it is drawn. Book sections
// are usually XHTML, where innerHTML is parsed as XML: decoding there would throw
// on a bare `&` or on `&nbsp;` and drop the paragraph's translation.
const translate = vi.hoisted(() =>
  vi.fn(async (texts: string[]) => texts.map(() => 'Je suppose que c&#39;est R&D,&nbsp;non ?')),
);
const viewSettings = vi.hoisted(() => ({ translationEnabled: true, translationProvider: 'deepl' }));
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
  getTranslators: () => [{ name: 'deepl', answersInHtml: true }],
}));

import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';

const XHTML = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><p>I guess that's just R&amp;D, right?</p></body></html>`;

afterEach(() => {
  cleanup();
  document.querySelectorAll('iframe').forEach((frame) => frame.remove());
});

it('draws a decoded translation into an XHTML section', async () => {
  const url = URL.createObjectURL(new Blob([XHTML], { type: 'application/xhtml+xml' }));
  const frame = document.createElement('iframe');
  document.body.append(frame);
  await new Promise((resolve) => {
    frame.onload = resolve;
    frame.src = url;
  });
  const doc = frame.contentDocument!;
  expect(doc.contentType).toBe('application/xhtml+xml');
  const paragraph = doc.querySelector('p')!;

  renderHook(() => useTextTranslation('book-1', doc.body));

  await expect
    .poll(() => paragraph.querySelector('.translation-target')?.textContent, { timeout: 3000 })
    .toBe("Je suppose que c'est R&D,\u00a0non ?");
  expect(translate).toHaveBeenCalledWith(["I guess that's just R&D, right?"]);
  URL.revokeObjectURL(url);
});
