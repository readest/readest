import type { Page } from '@playwright/test';

/** A word of the book: its section and its offset into that section's text. */
export interface Place {
  section: number;
  offset: number;
  word: string;
}

export interface Screen {
  first: Place;
  /** A quarter of the way in: still on screen after a change that keeps the page's start. */
  quarter: Place;
  last: Place;
  /** The first and last words with any part on screen, in a line an edge cuts too. */
  partial: { first: Place; last: Place };
}

export const comparePlaces = (a: Place, b: Place) => a.section - b.section || a.offset - b.offset;

/** Whether `place` is on the screen, between its first and last whole words. */
export const isOnScreen = (place: Place, screen: Screen) =>
  comparePlaces(place, screen.first) >= 0 && comparePlaces(place, screen.last) <= 0;

/**
 * The first and last whole words of the book on screen, measured from the
 * boxes the browser laid out. It doesn't ask the reader where it is, so a
 * reader that is wrong about its place is caught too. `book` counts the books
 * open side by side.
 */
export const readScreen = (page: Page, book = 0): Promise<Screen | null> =>
  page.evaluate((book) => {
    type Renderer = HTMLElement & { getContents?: () => { index: number; doc?: Document }[] };
    const view = document.querySelectorAll('foliate-view')[book] as
      | (HTMLElement & { renderer?: Renderer })
      | undefined;
    const renderer = view?.renderer;
    if (!renderer?.getContents) return null;
    const container = renderer.shadowRoot?.getElementById('container') ?? renderer;
    const area = container.getBoundingClientRect();
    const words: { section: number; offset: number; word: string }[] = [];
    const partial: typeof words = [];

    for (const { index, doc } of renderer.getContents()) {
      const iframe = doc?.defaultView?.frameElement;
      if (!doc?.body || !iframe) continue;
      const frame = iframe.getBoundingClientRect();
      // A PDF page is drawn at one size and scaled to its frame.
      const scale = frame.width / (iframe as HTMLElement).offsetWidth || 1;
      const shown = (rect: DOMRect) => {
        const left = frame.left + rect.left * scale;
        const top = frame.top + rect.top * scale;
        return {
          left,
          top,
          right: left + rect.width * scale,
          bottom: top + rect.height * scale,
        };
      };
      const touches = (rect: DOMRect) => {
        const r = shown(rect);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          r.right > area.left &&
          r.left < area.right &&
          r.bottom > area.top &&
          r.top < area.bottom
        );
      };
      const inside = (rect: DOMRect) => {
        const r = shown(rect);
        return (
          rect.width > 0 &&
          r.left >= area.left - 1 &&
          r.right <= area.right + 1 &&
          r.top >= area.top - 1 &&
          r.bottom <= area.bottom + 1
        );
      };

      const range = doc.createRange();
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      let offset = 0;
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text) {
        const start = offset;
        // Translations, hints and ruby are drawn over the book's own text.
        if (node.parentElement?.closest('rt, rp, style, script, .translation-target')) continue;
        offset += node.length;
        range.selectNodeContents(node);
        if (![...range.getClientRects()].some(touches)) continue;
        // Text without spaces is taken a character at a time.
        for (const match of node.data.matchAll(
          /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu,
        )) {
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const rects = [...range.getClientRects()];
          const place = { section: index, offset: start + match.index, word: match[0] };
          if (rects.some(touches)) partial.push(place);
          if (rects.length && rects.every(inside)) words.push(place);
        }
      }
    }
    for (const list of [words, partial]) {
      list.sort((a, b) => a.section - b.section || a.offset - b.offset);
    }
    const [first, last] = [words[0], words.at(-1)];
    const quarter = words[Math.floor(words.length / 4)];
    if (!first || !quarter || !last) return null;
    return { first, quarter, last, partial: { first: partial[0]!, last: partial.at(-1)! } };
  }, book);

/** The book's text after the word `from` and before the word `to`, in the loaded sections. */
export const textBetween = (page: Page, from: Place, to: Place): Promise<string> =>
  page.evaluate(
    ({ from, to }) => {
      const view = document.querySelector('foliate-view') as HTMLElement & {
        renderer: { getContents: () => { index: number; doc: Document }[] };
      };
      let text = '';
      const contents = view.renderer.getContents().sort((a, b) => a.index - b.index);
      for (const { index, doc } of contents) {
        if (index < from.section || index > to.section) continue;
        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        let section = '';
        for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text) {
          if (!node.parentElement?.closest('rt, rp, style, script, .translation-target')) {
            section += node.data;
          }
        }
        const start = index === from.section ? from.offset + from.word.length : 0;
        text += section.slice(start, index === to.section ? to.offset : undefined);
      }
      return text.trim();
    },
    { from, to },
  );

/**
 * Wait until the words on screen stay the same for most of a second, and
 * return them: a resize or a reflow starts late enough to read as settled.
 */
export const settledScreen = async (page: Page, book = 0): Promise<Screen> => {
  let previous = '';
  let same = 0;
  for (let i = 0; i < 75; i += 1) {
    const screen = await readScreen(page, book);
    const key = JSON.stringify(screen);
    same = screen && key === previous ? same + 1 : 0;
    if (screen && same >= 4) return screen;
    previous = key;
    await page.waitForTimeout(200);
  }
  throw new Error(`the page never settled: ${previous}`);
};
