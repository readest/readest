import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';

// The paginator sizes a section by where its text ends. Text scrolled out of a
// box, as in a wide equation, table or code block, is on no page, and counting
// it added blank pages to the end of a short chapter.

const TERMS = Array.from(
  { length: 60 },
  (_, i) => `<mo>+</mo><msup><mi>a</mi><mn>${i}</mn></msup>`,
).join('');
const WORDS = 'one line that is far too long for its box '.repeat(12);
const CELLS = Array.from({ length: 40 }, (_, i) => `<td>column ${i}</td>`).join('');

// Chromium scrolls the <math>, WebKit the box the app puts around it.
const MATH = `<div style="overflow: auto"><math xmlns="http://www.w3.org/1998/Math/MathML" display="block" style="overflow: auto; max-width: 100%"><mrow><mi>b</mi>${TERMS}</mrow></math></div>`;
const TABLE = `<div style="overflow: auto"><table style="white-space: nowrap"><tr>${CELLS}</tr></table></div>`;
const CODE = `<pre style="overflow-x: auto; white-space: pre">${WORDS}</pre>`;
const CUT = `<div style="overflow: hidden; white-space: nowrap">${WORDS}</div>`;
const NESTED = `<div style="overflow: auto"><div style="width: 3000px">${CODE}</div></div>`;
const OPEN = `<div style="white-space: nowrap">${WORDS}</div>`;

const makeSection = (body: string, { dir = 'ltr', css = '' } = {}) => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" dir="${dir}">
  <head><style>body { font: 16px/1.5 serif; } ${css}</style></head>
  <body><p>before</p>${body}<p id="after">after</p></body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

const waitForStabilized = (el: HTMLElement, timeout = 10000) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stabilized timeout')), timeout);
    el.addEventListener(
      'stabilized',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

const frames = (n = 2) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
    step(n);
  });

describe('paginator sizes a section without the text its scroll boxes hide (browser)', () => {
  let paginator: Renderer | null = null;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  const close = async () => {
    if (!paginator) return;
    await frames();
    try {
      paginator.destroy();
    } catch {
      /* iframe body may already be torn down */
    }
    paginator.remove();
    paginator = null;
  };
  afterEach(close);

  /** The pages of a section, in the paginator's columns. */
  const pagesOf = async (
    body: string,
    options: Parameters<typeof makeSection>[1] & { columns?: number } = {},
  ) => {
    await close();
    const el = document.createElement('foliate-paginator') as Renderer;
    Object.assign(el.style, {
      width: '1000px',
      height: '600px',
      position: 'absolute',
      left: '0',
      top: '0',
    });
    el.setAttribute('max-column-count', String(options.columns ?? 2));
    document.body.appendChild(el);
    paginator = el;
    el.open({ dir: options.dir, sections: [makeSection(body, options)] } as unknown as BookDoc);
    const stabilized = waitForStabilized(el);
    await el.goTo({ index: 0 });
    await stabilized;
    await frames();
    const doc = el.getContents()[0]!.doc;
    const column = doc.documentElement.getBoundingClientRect().width;
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect().width;
    return Math.round(frame / column);
  };

  const boxes = { equation: MATH, table: TABLE, 'code block': CODE, 'cut line': CUT };
  for (const [name, body] of Object.entries(boxes)) {
    for (const columns of [1, 2]) {
      it(`adds no page for a wide ${name} in ${columns} column(s)`, async () => {
        expect(await pagesOf(body, { columns })).toBe(1);
      });
    }
  }

  it('adds no page for a scroll box inside another', async () => {
    expect(await pagesOf(NESTED)).toBe(1);
  });

  it('adds no page for a wide table in a right-to-left chapter', async () => {
    expect(await pagesOf(TABLE, { dir: 'rtl' })).toBe(1);
  });

  it('keeps the pages of the text after a wide equation', async () => {
    const text = `<p>${'Plain text after the equation. '.repeat(400)}</p>`;
    const plain = await pagesOf(text);
    expect(plain).toBeGreaterThan(2);
    expect(await pagesOf(MATH + text)).toBeGreaterThanOrEqual(plain);
  });

  // The body's box is then one page, whatever its text takes.
  it('keeps the pages of a chapter whose body is one page tall', async () => {
    const css = 'html, body { height: 100%; }';
    const text = `<p>${'Plain text before the line. '.repeat(400)}</p>`;
    const plain = await pagesOf(text, { css });
    expect(plain).toBeGreaterThan(2);
    const pages = await pagesOf(text + CUT.repeat(2), { css });
    expect(pages).toBeGreaterThanOrEqual(plain);
    expect(pages).toBeLessThanOrEqual(plain + 1);
  });

  it('still reaches a wide line that nothing clips', async () => {
    expect(await pagesOf(OPEN)).toBeGreaterThan(1);
  });
});
