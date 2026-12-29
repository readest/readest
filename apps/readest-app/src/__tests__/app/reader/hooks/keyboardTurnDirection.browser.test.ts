import { afterEach, expect, it } from 'vitest';
import 'foliate-js/view.js';
import { keyboardTurnDirection } from '@/app/reader/hooks/useAutoPageTurn';

// Follow-up to readest/readest#10068: one column in a wide window leaves room on both
// sides, where the pages before and after are hidden. Shift+arrows went on selecting
// there, and the page turned only once the selection's end left the window. In a
// right-to-left book it then turned the wrong way.

type View = HTMLElement & {
  open(book: unknown): Promise<void>;
  goTo(target: number): Promise<unknown>;
  next(): Promise<void>;
  renderer: HTMLElement & { getContents(): { doc: Document }[] };
};

let view: View | null = null;
afterEach(() => {
  view?.remove();
  view = null;
});

it.each([
  ['ltr', 'It was a long conversation and nobody wanted it to end before dinner. '],
  ['rtl', 'كانت محادثة طويلة ولم يرغب أحد في أن تنتهي قبل العشاء. '],
])('turns to the page the selection moves onto as soon as it leaves this one (%s)', async (dir, text) => {
  view = document.createElement('foliate-view') as View;
  Object.assign(view.style, { display: 'block', width: '1200px', height: '400px' });
  document.body.append(view);
  const html = `<!doctype html><html dir="${dir}"><body><p style="font: 20px/30px serif">${text.repeat(120)}</p></body></html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  await view.open({ dir, sections: [{ linear: 'yes', load: async () => src }] });
  view.renderer.setAttribute('max-inline-size', '400px');
  view.renderer.setAttribute('max-column-count', '1');
  await view.goTo(0);
  await view.next();
  await new Promise((resolve) => setTimeout(resolve, 300));

  const contents = view.renderer.getContents();
  const { doc } = contents[0]!;
  const node = doc.querySelector('p')!.firstChild as Text;
  const frame = doc.defaultView!.frameElement!;
  const page = frame.closest('#container')!.getBoundingClientRect();
  const reader = view.getBoundingClientRect();
  expect(page.width).toBeLessThan(reader.width / 2);
  // Where the caret is at each character, in window coordinates. WebKit has none at
  // the space a line wraps at.
  const caret = doc.createRange();
  const carets = Array.from({ length: node.length }, (_, at) => {
    caret.setStart(node, at);
    caret.collapse(true);
    const { left, height } = caret.getBoundingClientRect();
    return { at, height, x: left + frame.getBoundingClientRect().left };
  }).filter(({ height }) => height > 0);
  const isShown = ({ x }: { x: number }) => x >= page.left && x <= page.right;
  const start = carets.findIndex(isShown);
  const end = carets.findLastIndex(isShown);
  const [before, first] = [carets[start - 1]!.at, carets[start]!.at];
  const [last, past] = [carets[end]!.at, carets[end + 1]!.at];
  const turnFor = (anchor: number, focus: number) => {
    doc.getSelection()!.setBaseAndExtent(node, anchor, node, focus);
    return keyboardTurnDirection(contents, reader, dir === 'rtl');
  };
  expect(turnFor(first, last), 'still on the page').toBe(null);
  expect(turnFor(first, past), 'the first caret past the page').toBe('next');
  expect(turnFor(last, before), 'the last caret before the page').toBe('prev');
});
