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
  /** The size the first word's section is drawn at: all a zoom changes on a PDF page. */
  size: string;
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
    const sizes: Record<number, string> = {};

    for (const { index, doc } of renderer.getContents()) {
      const iframe = doc?.defaultView?.frameElement;
      if (!doc?.body || !iframe) continue;
      const frame = iframe.getBoundingClientRect();
      sizes[index] = `${Math.round(frame.width)}x${Math.round(frame.height)}`;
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
    const edges = { first: partial[0]!, last: partial.at(-1)! };
    return { first, quarter, last, partial: edges, size: sizes[first.section]! };
  }, book);

/** The text of every loaded section, which the offsets of a {@link Place} count in. */
export const loadedText = (page: Page): Promise<Record<number, string>> =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as HTMLElement & {
      renderer: { getContents: () => { index: number; doc: Document }[] };
    };
    const texts: Record<number, string> = {};
    for (const { index, doc } of view.renderer.getContents()) {
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      let text = '';
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text) {
        if (!node.parentElement?.closest('rt, rp, style, script, .translation-target')) {
          text += node.data;
        }
      }
      texts[index] = text;
    }
    return texts;
  });

/** The book's text after the word `from` and before the word `to`. */
export const textBetween = (texts: Record<number, string>, from: Place, to: Place): string => {
  let between = '';
  for (let section = from.section; section <= to.section; section += 1) {
    const text = texts[section];
    if (text === undefined) throw new Error(`section ${section} was never loaded`);
    const start = section === from.section ? from.offset + from.word.length : 0;
    between += text.slice(start, section === to.section ? to.offset : undefined);
  }
  return between.trim();
};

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
