import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// In a two-page spread, a section can start beside the end of the one before.
// The page is named by the section in its first column, but a jump into the
// second one is where the reader is: laying the page out again must keep it.

// Blocks of a fixed height, so that no font decides which page they are on.
const makeSection = (name: string, blocks: number) => {
  const body = Array.from(
    { length: blocks },
    (_, i) => `<p id="${name}-${i}">${name} block ${i}</p>`,
  ).join('');
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>p { height: 40px; margin: 0; overflow: hidden; break-inside: avoid; }</style></head>
  <body>${body}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// The scroll listener takes its second look at the page 250 ms after a scroll.
const SETTLE_MS = 500;

describe('Paginator resize after a jump into the second column (browser)', () => {
  let paginator: Renderer;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    await sleep(50);
    paginator.destroy();
    paginator.remove();
  });

  const container = () =>
    (paginator as unknown as HTMLElement).shadowRoot!.querySelector('#container') as HTMLElement;

  /** The column an element is in: 0 and 1 are on screen. */
  const columnOf = (id: string) => {
    const box = container().getBoundingClientRect();
    for (const { doc } of paginator.getContents()) {
      const node = doc.getElementById(id);
      if (!node) continue;
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
      const left = frame.left + node.getBoundingClientRect().left - box.left;
      return Math.floor(left / (box.width / 2));
    }
    return NaN;
  };

  const anchors = {
    'a range': (id: string) => (doc: Document) => {
      const range = doc.createRange();
      range.selectNodeContents(doc.getElementById(id)!);
      return range;
    },
    'an element': (id: string) => (doc: Document) => doc.getElementById(id)!,
    "the section's start": () => 0,
  };

  for (const [kind, target, anchor] of [
    ['a range', 'b-0', anchors['a range']('b-0')],
    ['a range further down', 'b-9', anchors['a range']('b-9')],
    ['an element', 'b-0', anchors['an element']('b-0')],
    ["the section's start", 'b-0', anchors["the section's start"]()],
  ] as const) {
    it(`keeps ${kind} on screen`, async () => {
      paginator = document.createElement('foliate-paginator') as Renderer;
      Object.assign(paginator.style, {
        width: '1000px',
        height: '700px',
        position: 'absolute',
        left: '0',
        top: '0',
      });
      document.body.appendChild(paginator);
      paginator.setAttribute('max-inline-size', '720px');
      paginator.setAttribute('max-column-count', '2');
      const book = { sections: [makeSection('a', 34), makeSection('b', 60)] };
      paginator.open(book as unknown as BookDoc);
      await paginator.goTo({ index: 0 });
      await sleep(SETTLE_MS);

      await paginator.goTo({ index: 1, anchor } as Parameters<Renderer['goTo']>[0]);
      await sleep(SETTLE_MS);
      expect(columnOf(target)).toBe(1);

      const seen: Record<number, number> = {};
      for (const height of [620, 540, 460, 380, 460, 540, 620, 700]) {
        paginator.style.height = `${height}px`;
        await sleep(SETTLE_MS);
        seen[height] = columnOf(target);
        expect([0, 1], `at ${height}px: ${JSON.stringify(seen)}`).toContain(seen[height]);
      }
    }, 20000);
  }
});
