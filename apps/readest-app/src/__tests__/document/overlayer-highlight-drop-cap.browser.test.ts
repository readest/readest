import { afterEach, describe, expect, it } from 'vitest';
import { Overlayer } from 'foliate-js/overlayer.js';

// readest/readest#8178: a drop cap floats beside the first lines of its
// paragraph, so its rect spans those lines. The highlight joined it with the
// first line's rect and painted the union, over the next line up to the first
// line's end, cutting the word there. A highlight must paint the range's own
// text, all of it, and nothing past it: drop caps that float must stay apart,
// and tall text that doesn't float must keep its full height.

type Box = { left: number; top: number; right: number; bottom: number };

const BASE_CSS = `
  html { font-size: 16px; line-height: 1.2; }
  body { margin: 20px; width: 500px; }
  p { margin: 0 0 1em; }`;
const CJK_CSS = `
  html { writing-mode: vertical-rl; }
  body { height: 240px; width: auto; }`;
const TEXT =
  'nce upon a time, in a kingdom by the sea, there lived a bulging old lighthouse ' +
  'keeper who counted every wave that broke against the rocks. He kept a ledger ' +
  'of them, page after page, and no one ever read it.';
const CJK_TEXT =
  '从前，在海边的一个王国里，住着一位年迈的灯塔看守人，他数着每一道拍打礁石的浪花，一页又一页地记在账本里。';

// Text this far into a painted box counts as painted over: the caps pad the
// first and last rect by 2px, and a float box may end a pixel or two past the
// line beside it.
const TOLERANCE = 3;

const frames: HTMLElement[] = [];

const mount = async (css: string, html: string) => {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:relative;width:560px;height:320px';
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'border:0;width:560px;height:320px;display:block';
  wrap.append(iframe);
  document.body.append(wrap);
  frames.push(wrap);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}${css}</style>
    </head><body>${html}</body></html>`);
  doc.close();
  await doc.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { wrap, doc };
};

const textNodes = (doc: Document) => {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  return nodes;
};

// From the start of the body's text through the end of `endText`.
const rangeTo = (doc: Document, endText: string) => {
  const nodes = textNodes(doc);
  const end = nodes.find((n) => n.data.includes(endText))!;
  const range = doc.createRange();
  range.setStart(nodes[0]!, 0);
  range.setEnd(end, end.data.indexOf(endText) + endText.length);
  return range;
};

// The line boxes of the text inside the range, or outside it.
const textRects = (doc: Document, range: Range, inside: boolean) => {
  const rects: Box[] = [];
  for (const node of textNodes(doc)) {
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    const within = range.intersectsNode(node);
    const pieces: [number, number][] = inside
      ? within
        ? [[start, end]]
        : []
      : within
        ? [
            [0, start],
            [end, node.length],
          ]
        : [[0, node.length]];
    for (const [s, e] of pieces) {
      if (s >= e) continue;
      const r = doc.createRange();
      r.setStart(node, s);
      r.setEnd(node, e);
      for (const { left, top, right, bottom } of r.getClientRects())
        if (right - left > 1 && bottom - top > 1) rects.push({ left, top, right, bottom });
    }
  }
  return rects;
};

const paint = (doc: Document, wrap: HTMLElement, range: Range, vertical: boolean) => {
  const overlayer = new Overlayer(doc);
  wrap.append(overlayer.element);
  overlayer.add('tts', range, Overlayer.highlight, { color: 'blue', vertical });
  return Array.from(overlayer.element.querySelectorAll('g > *'), (el) => {
    const { x, y, width, height } = (el as SVGGraphicsElement).getBBox();
    return { left: x, top: y, right: x + width, bottom: y + height };
  });
};

const overlap = (a: Box, b: Box) =>
  Math.min(
    Math.min(a.right, b.right) - Math.max(a.left, b.left),
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
  );

const covered = (shapes: Box[], x: number, y: number) =>
  shapes.some((s) => x >= s.left && x <= s.right && y >= s.top && y <= s.bottom);

const cases: { name: string; css: string; html: string; end: string; vertical?: boolean }[] = [
  {
    name: 'a 2em floated ::first-letter, sentence ending on line 1',
    css: 'p::first-letter { float: left; font-size: 2em; margin-bottom: -0.1em; }',
    html: `<p>O${TEXT}</p>`,
    end: 'by the sea,',
  },
  {
    name: 'a 3em floated ::first-letter, sentence ending on line 1',
    css: 'p::first-letter { float: left; font-size: 3em; margin-bottom: -0.1em; }',
    html: `<p>O${TEXT}</p>`,
    end: 'by the sea,',
  },
  {
    name: 'a floated ::first-letter after an opening quote',
    css: 'p::first-letter { float: left; font-size: 2em; }',
    html: `<p>“O${TEXT}</p>`,
    end: 'by the sea,',
  },
  {
    name: 'a floated span drop cap',
    css: '.dc { float: left; font-size: 3em; line-height: 1; }',
    html: `<p><span class="dc">O</span>${TEXT}</p>`,
    end: 'by the sea,',
  },
  {
    name: 'a floated ::first-letter in vertical-rl text',
    css: `${CJK_CSS} p::first-letter { float: left; font-size: 2em; }`,
    html: `<p>${CJK_TEXT}</p>`,
    end: '一个王国',
    vertical: true,
  },
  {
    name: 'a raised ::first-letter that does not float',
    css: 'p::first-letter { font-size: 2.5em; }',
    html: `<p>O${TEXT}</p>`,
    end: 'the rocks.',
  },
  {
    name: 'inline text at 2.5em',
    css: '.big { font-size: 2.5em; }',
    html: `<p>Some text before a <span class="big">BIG</span> word, and more text that wraps onto the next line of the paragraph here. Then the rest.</p>`,
    end: 'paragraph here.',
  },
  {
    name: 'a paragraph with no drop cap',
    css: '',
    html: `<p>O${TEXT}</p>`,
    end: 'the rocks.',
  },
];

describe('Overlayer highlight around drop caps (#8178)', () => {
  afterEach(() => {
    for (const el of frames.splice(0)) el.remove();
  });

  it.each(cases)('paints the range and nothing past it: $name', async (c) => {
    const { wrap, doc } = await mount(c.css, c.html);
    const range = rangeTo(doc, c.end);
    const shapes = paint(doc, wrap, range, !!c.vertical);
    expect(shapes.length).toBeGreaterThan(0);

    // nothing painted over text outside the range
    for (const text of textRects(doc, range, false))
      for (const shape of shapes)
        expect(
          overlap(shape, text),
          `painted ${JSON.stringify(shape)} over text outside the range ${JSON.stringify(text)}`,
        ).toBeLessThanOrEqual(TOLERANCE);

    // every part of the range's own text painted
    for (const text of textRects(doc, range, true))
      for (const fx of [0.05, 0.5, 0.95])
        for (const fy of [0.05, 0.5, 0.95]) {
          const x = text.left + (text.right - text.left) * fx;
          const y = text.top + (text.bottom - text.top) * fy;
          expect(
            covered(shapes, x, y),
            `left (${x}, ${y}) of ${JSON.stringify(text)} unpainted`,
          ).toBe(true);
        }
  });
});
