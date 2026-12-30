import { afterEach, describe, expect, it } from 'vitest';
import 'foliate-js/view.js';
import { rangeFromAnchorToPoint, trimSelectionToPage } from '@/utils/sel';

// readest/readest#9750: a drag that ends beside a line, or just past the last one
// of the page, gets its end on the next page. That text was selected unseen.

type View = HTMLElement & {
  open(book: unknown): Promise<void>;
  goTo(target: number): Promise<unknown>;
  next(): Promise<void>;
  renderer: HTMLElement & { getContents(): { doc: Document }[] };
};

const EN = 'It was a long conversation and nobody in the room wanted it to end before dinner. ';
const ZH = '缘溪行，忘路之远近。忽逢桃花林，夹岸数百步，中无杂树，芳草鲜美，落英缤纷。';

let view: View | null = null;
afterEach(() => {
  view?.remove();
  view = null;
});

const open = async (text: string, style = '', flow = 'paginated', width = 400) => {
  view = document.createElement('foliate-view') as View;
  Object.assign(view.style, { display: 'block', width: `${width}px`, height: '400px' });
  document.body.append(view);
  const html = `<!doctype html><html style="${style}"><body><p style="font: 20px/30px serif">${text.repeat(60)}</p></body></html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  await view.open({ dir: 'ltr', sections: [{ linear: 'yes', load: async () => src }] });
  view.renderer.setAttribute('flow', flow);
  await view.goTo(0);
  const { doc } = view.renderer.getContents()[0]!;
  await doc.fonts.ready;
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { doc, text: doc.querySelector('p')!.firstChild as Text };
};

// The first and the last character that are drawn on the page
const shown = (doc: Document, text: Text, page = view!.getBoundingClientRect()) => {
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
  const on: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (!text.data[i]!.trim()) continue;
    const range = doc.createRange();
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    const rect = range.getBoundingClientRect();
    const x = (rect.left + rect.right) / 2 + frame.left;
    const y = (rect.top + rect.bottom) / 2 + frame.top;
    if (x > page.left && x < page.right && y > page.top && y < page.bottom) on.push(i);
  }
  return { first: on[0]!, last: on.at(-1)! };
};

const drag = (doc: Document, text: Text, anchor: number, focus: number) => {
  const sel = doc.getSelection()!;
  sel.setBaseAndExtent(text, anchor, text, focus);
  return { cut: trimSelectionToPage(sel), anchor: sel.anchorOffset, focus: sel.focusOffset };
};

describe('trimSelectionToPage', () => {
  for (const [name, style] of [
    ['Chinese', ''],
    ['vertical Chinese', 'writing-mode: vertical-rl'],
  ] as const)
    it(`ends at the last character of the page in ${name} text`, async () => {
      const { doc, text } = await open(ZH, style);
      const { last } = shown(doc, text);
      for (const past of [1, 2, 300])
        expect(drag(doc, text, 4, last + 1 + past)).toEqual({
          cut: true,
          anchor: 4,
          focus: last + 1,
        });
      expect(drag(doc, text, 4, last + 1).cut).toBe(false);
      expect(drag(doc, text, 4, last - 5).cut).toBe(false);
    });

  it('keeps a word whole that the end of the page cuts', async () => {
    const { doc, text } = await open(EN, 'word-break: break-all');
    const { last } = shown(doc, text);
    const end = last + 1 + text.data.slice(last + 1).search(/\W/);
    expect(end).toBeGreaterThan(last + 1);
    expect(drag(doc, text, 9, last + 200)).toEqual({ cut: true, anchor: 9, focus: end });
  });

  it('ends at the first character of the page when dragged back', async () => {
    const { doc, text } = await open(ZH);
    await view!.next();
    const { first, last } = shown(doc, text);
    expect(first).toBeGreaterThan(50);
    expect(drag(doc, text, last - 5, first - 40)).toEqual({
      cut: true,
      anchor: last - 5,
      focus: first,
    });
    // Begun on the page before: only the end of the drag is on this one.
    expect(drag(doc, text, 4, last + 100)).toEqual({ cut: true, anchor: 4, focus: last + 1 });
  });

  it('ends on the page shown when a single column leaves room beside it', async () => {
    // readest/readest#10068: the pages before and after are hidden there, not absent.
    const { doc, text } = await open(ZH, '', 'paginated', 1600);
    view!.renderer.setAttribute('max-column-count', '1');
    await view!.next();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const page = view!.renderer.shadowRoot!.querySelector('#container')!.getBoundingClientRect();
    expect(page.width).toBeLessThan(800);
    const { first, last } = shown(doc, text, page);
    expect(drag(doc, text, first + 4, last + 101)).toEqual({
      cut: true,
      anchor: first + 4,
      focus: last + 1,
    });
    expect(drag(doc, text, last - 5, first - 40)).toEqual({
      cut: true,
      anchor: last - 5,
      focus: first,
    });
  });

  it('leaves scrolled mode alone', async () => {
    const { doc, text } = await open(ZH, '', 'scrolled');
    const { last } = shown(doc, text);
    expect(drag(doc, text, 4, last + 100).cut).toBe(false);
  });
});

it("Readest's own handles don't reach the next page either", async () => {
  // In a wide window the strip beside the text is part of the next page's column.
  const { doc, text } = await open(ZH, '', 'paginated', 1000);
  const { last } = shown(doc, text);
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
  const page = view!.getBoundingClientRect();
  const [x, y] = [page.right - 2 - frame.left, page.top + 200 - frame.top];
  expect(doc.caretPositionFromPoint(x, y)!.offset).toBeGreaterThan(last + 1);

  const range = rangeFromAnchorToPoint(doc, text, 4, x, y)!;
  expect([range.startOffset, range.endOffset]).toEqual([4, last + 1]);
});

it("Readest's own handles leave the hidden half of a Chinese word", async () => {
  // Moving the text by one character moves the end of the page into a word.
  const ends: string[] = [];
  for (const style of ['', 'text-indent: 20px']) {
    const { doc, text } = await open('中国'.repeat(10), style);
    const { last } = shown(doc, text);
    ends.push(text.data[last]!);
    const char = doc.createRange();
    char.setStart(text, last);
    char.setEnd(text, last + 1);
    const { right, top, bottom } = char.getBoundingClientRect();
    const range = rangeFromAnchorToPoint(doc, text, 4, right - 2, (top + bottom) / 2)!;
    expect([range.startOffset, range.endOffset]).toEqual([4, last + 1]);
    view!.remove();
  }
  expect(ends.sort()).toEqual(['中', '国']);
});
