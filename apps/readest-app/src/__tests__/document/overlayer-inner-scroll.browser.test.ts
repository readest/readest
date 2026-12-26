import { afterEach, describe, expect, it } from 'vitest';
import 'foliate-js/view.js';
import { Overlayer } from 'foliate-js/overlayer.js';

// readest/readest#9095: a table wider than the page scrolls in a frame of its
// own. The marks on its text stayed where they were drawn, on other words.

type View = HTMLElement & { open(book: unknown): Promise<void>; renderer: HTMLElement };
type Box = { left: number; top: number; right: number; bottom: number };
type Rect = Box & { page: Box };

// Draws nothing; keeps the rects the overlayer painted last for each key.
const painted = new Map<string, Rect[]>();
const record = (key: string) => (rects: Rect[]) => {
  painted.set(key, [...rects]);
  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  g.dataset['key'] = key;
  return g;
};

let view: View | null = null;
let frame: HTMLIFrameElement | null = null;
let svg: SVGElement | null = null;
afterEach(() => {
  view?.remove();
  frame?.remove();
  svg?.remove();
  view = frame = svg = null;
  painted.clear();
});

const TABLE = `<p id="before">Before the table</p>
  <div id="box" style="width:200px;overflow:auto"><table style="border-spacing:0;white-space:nowrap"><tr>
    <td style="padding:0"><div style="width:150px" id="near">Near cell</div></td>
    <td style="padding:0"><div style="width:150px" id="edge">Words at the edge of it</div></td>
    <td style="padding:0"><div style="width:400px" id="far">Far cell</div></td>
  </tr></table></div>
  <p id="after">After the table</p>`;

const openPage = async (html: string) => {
  view = document.createElement('foliate-view') as View;
  document.body.append(view);
  await view.open({
    dir: 'ltr',
    rendition: { layout: 'pre-paginated', viewport: { width: 600, height: 900 } },
    sections: [{ linear: 'yes', load: async () => ({ src: 'srcdoc', data: '<p>x</p>' }) }],
  });
  frame = document.createElement('iframe');
  frame.style.cssText = 'width:600px;height:600px;border:0';
  frame.srcdoc = `<!doctype html><body style="margin:0 50px;font:16px/24px sans-serif">${html}</body>`;
  document.body.append(frame);
  await new Promise((resolve) => frame!.addEventListener('load', resolve, { once: true }));
  const doc = frame.contentDocument!;
  let overlayer!: InstanceType<typeof Overlayer>;
  view.renderer.dispatchEvent(
    new CustomEvent('create-overlayer', {
      detail: { doc, index: 0, attach: (o: typeof overlayer) => (overlayer = o) },
    }),
  );
  // Attached, as an SVG outside the page has no boxes to measure.
  overlayer.element.style.cssText = 'position:absolute;width:600px;height:600px';
  document.body.append(overlayer.element);
  svg = overlayer.element;
  const rangeOf = (id: string) => {
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById(id)!);
    return range;
  };
  const mark = (id: string) => overlayer.add(id, rangeOf(id), record(id));
  const scroll = async (left: number, id = 'box') => {
    const box = doc.getElementById(id)!;
    const scrolled = new Promise((resolve) =>
      box.addEventListener('scroll', resolve, { once: true }),
    );
    box.scrollLeft = left;
    await scrolled;
  };
  return { doc, overlayer, rangeOf, mark, scroll };
};

describe('Overlayer: text in a box that scrolls (#9095)', () => {
  it('keeps a mark on its words when the box scrolls', async () => {
    const { rangeOf, mark, scroll } = await openPage(TABLE);
    mark('near');
    expect(painted.get('near')![0]!.left).toBeCloseTo(50);

    await scroll(40);
    expect(rangeOf('near').getBoundingClientRect().left).toBeCloseTo(10);
    const [rect] = painted.get('near')!;
    expect(rect!.right).toBeCloseTo(rangeOf('near').getBoundingClientRect().right);

    await scroll(0);
    expect(painted.get('near')![0]!.left).toBeCloseTo(50);
  });

  it('paints only the part of a mark that the box shows', async () => {
    const { doc, rangeOf, mark, scroll } = await openPage(TABLE);
    const box = doc.getElementById('box')!.getBoundingClientRect();
    mark('edge');
    mark('far');
    expect(rangeOf('edge').getBoundingClientRect().right).toBeGreaterThan(box.right);
    expect(painted.get('edge')![0]!.right, 'past the right edge').toBeCloseTo(box.right);
    expect(painted.get('far'), 'out of view').toEqual([]);

    await scroll(170);
    expect(painted.get('edge')![0]!.left, 'past the left edge').toBeCloseTo(box.left);
    expect(painted.get('far')).toHaveLength(1);

    await scroll(400);
    expect(painted.get('edge'), 'scrolled out').toEqual([]);
  });

  it('answers a click where the words are after a scroll', async () => {
    const { overlayer, rangeOf, mark, scroll } = await openPage(TABLE);
    mark('edge');
    const { left, top } = rangeOf('edge').getBoundingClientRect();
    expect(overlayer.hitTest({ x: left + 20, y: top + 5 } as MouseEvent)[0]).toBe('edge');
    await scroll(140);
    expect(overlayer.hitTest({ x: left + 40, y: top + 5 } as MouseEvent)[0]).toBeUndefined();
    expect(overlayer.hitTest({ x: left - 120, y: top + 5 } as MouseEvent)[0]).toBe('edge');
  });

  it('draws only the marks in the box again, and keeps how the marks are stacked', async () => {
    const { overlayer, mark, scroll } = await openPage(TABLE);
    for (const id of ['before', 'near', 'after']) mark(id);
    painted.clear();
    await scroll(40);
    expect([...painted.keys()]).toEqual(['near']);
    const keys = Array.from<SVGElement>(overlayer.element.querySelectorAll('[data-key]'));
    expect(keys.map((g) => g.dataset['key'])).toEqual(['before', 'near', 'after']);
  });

  // Nothing is cut off here: the text past the box still shows.
  it.each([
    'overflow:visible',
    'overflow:auto;width:700px',
  ])('paints a mark in full in a box with %s', async (style) => {
    const { rangeOf, mark } = await openPage(TABLE.replace('overflow:auto', style));
    mark('edge');
    const { left, right } = rangeOf('edge').getBoundingClientRect();
    expect(painted.get('edge')![0]!.left).toBeCloseTo(left);
    expect(painted.get('edge')![0]!.right).toBeCloseTo(right);
  });

  it('paints a mark in full where it is placed outside the box', async () => {
    const { rangeOf, mark } = await openPage(
      TABLE.replace(
        'id="near">Near cell',
        'id="near">Near cell<b id="out" style="position:absolute;left:400px;top:300px">A note</b>',
      ),
    );
    mark('out');
    expect(painted.get('out')).toHaveLength(1);
    expect(painted.get('out')![0]!.left).toBeCloseTo(rangeOf('out').getBoundingClientRect().left);
  });

  it('keeps marks inside the border of the box', async () => {
    const { doc, mark } = await openPage(
      TABLE.replace('overflow:auto', 'overflow:auto;border:10px solid'),
    );
    mark('edge');
    const box = doc.getElementById('box')!.getBoundingClientRect();
    expect(painted.get('edge')![0]!.right).toBeCloseTo(box.right - 10);
  });

  it('paints every row of a box taller than its column', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => `<tr><td id="r${i}">Row ${i}</td></tr>`);
    const { doc, rangeOf, mark } = await openPage(
      `<div style="height:150px;width:500px;columns:2;column-fill:auto"><p>First</p><div id="box" style="overflow:auto"><table style="width:600px">${rows.join('')}</table></div></div>`,
    );
    const box = doc.getElementById('box')!;
    expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
    for (const id of ['r0', 'r5', 'r11']) {
      mark(id);
      expect(painted.get(id)![0]!.left, id).toBeCloseTo(rangeOf(id).getBoundingClientRect().left);
    }
  });

  const boxesOf = (element: SVGElement) =>
    Array.from<SVGGraphicsElement>(element.querySelectorAll('g > *')).map((el) => el.getBBox());
  const LINES = `<div id="box" style="width:300px;height:50px;overflow:auto"><div style="font:20px/30px sans-serif" id="t">First line<br>Second line<br>Third line<br>Fourth line</div></div>`;

  describe.each(['horizontal-tb', 'vertical-rl'])('lines that the box cuts, %s', (writingMode) => {
    it.each([
      ['underline', 1],
      ['strikethrough', 0.5],
      ['squiggly', 1],
      ['dashedUnderline', 1],
    ] as const)('keeps each %s on its line', async (style, at) => {
      const vertical = writingMode === 'vertical-rl';
      const { doc, overlayer, rangeOf } = await openPage(
        vertical
          ? LINES.replace(
              'width:300px;height:50px',
              `width:50px;height:300px;writing-mode:${writingMode}`,
            )
          : LINES,
      );
      type Size = { x: number; y: number; width: number; height: number };
      const across = ({ x, y, width, height }: Size) =>
        vertical ? ([x, width] as const) : ([y, height] as const);
      const box = doc.getElementById('box')!;
      const [start, size] = across(box.getBoundingClientRect());
      const inView = (place: number, margin: number) =>
        place > start + margin && place < start + size - margin;
      for (const scrolled of [0, 5, 12, 20, 40]) {
        if (vertical) box.scrollLeft = -scrolled;
        else box.scrollTop = scrolled;
        overlayer.add('t', rangeOf('t'), Overlayer[style], { writingMode });
        const places = [...rangeOf('t').getClientRects()]
          .filter((r) => r.width > 0 && r.height > 0)
          .map(across)
          .map(([edge, length]) => edge + length * at);
        const drawn = boxesOf(overlayer.element)
          .map(across)
          .map(([edge, length]) => edge + length / 2);
        const near = (a: number) => (b: number) => Math.abs(a - b) < 3;
        // About a pixel from the edge, either is fine.
        for (const place of places.filter((p) => inView(p, 1.5))) {
          expect(drawn.some(near(place)), `the line at ${place}, scrolled ${scrolled}`).toBe(true);
        }
        for (const mark of drawn) {
          const lines = places.filter((p) => inView(p, -1.5));
          expect(lines.some(near(mark)), `a mark at ${mark}, scrolled ${scrolled}`).toBe(true);
        }
      }
    });
  });

  // Glyphs can be taller than their line, and stick out of a box that has
  // nothing to scroll to. Readest sets `overflow: auto` on every formula.
  it.each([
    [
      'an inline formula',
      '<p id="t">Before <math style="overflow:auto"><mi>x</mi><mo>=</mo><mi>y</mi></math> after</p>',
    ],
    [
      'an inline fraction',
      '<p id="t">Before <math style="overflow:auto"><mfrac><mi>x</mi><mi>y</mi></mfrac></math> after</p>',
    ],
    [
      'an inline element',
      '<p id="t">Before <span style="overflow:auto">the words</span> after</p>',
    ],
    [
      'the last line of a tight code block',
      '<div style="width:200px;overflow:auto;font:16px/1 serif" id="box"><div id="t" style="width:150px">One<br>Two</div><div style="width:600px"></div></div>',
    ],
  ])('paints %s in full', async (_, html) => {
    const { doc, overlayer, rangeOf } = await openPage(html);
    const range = rangeOf('t');
    overlayer.add('r', range, record('r'));
    const rects = painted.get('r')!;
    const texts: DOMRect[] = [];
    const walker = doc.createTreeWalker(doc.getElementById('t')!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = doc.createRange();
      text.selectNodeContents(walker.currentNode);
      texts.push(...text.getClientRects());
    }
    const edges = ({ left, top, right, bottom }: Box) => [left, top, right, bottom];
    expect(rects.map(edges)).toEqual(texts.map(edges));

    // Not kept to the box, which would split the highlight of a line.
    const page = doc.documentElement.getBoundingClientRect().height;
    expect(rects.map((r) => r.page.bottom - r.page.top)).toEqual(rects.map(() => page));
    overlayer.add('r', range, Overlayer.underline);
    expect(boxesOf(overlayer.element)).toHaveLength(rects.length);
  });

  // readest/readest#8117: lines set closer than the font's box overlap, and
  // are told apart by their equal height, which a cut line doesn't have.
  it('keeps two lines apart where the box cuts one of them', async () => {
    const { doc, overlayer } = await openPage(
      LINES.replace('20px/30px', '20px/14px').replace('height:50px', 'height:24px'),
    );
    const box = doc.getElementById('box')!;
    const { top, bottom } = box.getBoundingClientRect();
    const lines = doc.getElementById('t')!.childNodes;
    const range = doc.createRange();
    range.setStart(lines[0]!, 6);
    range.setEnd(lines[2]!, 4);
    for (const scrollTop of [0, 2, 6]) {
      box.scrollTop = scrollTop;
      overlayer.add('t', range, Overlayer.highlight);
      const strips = boxesOf(overlayer.element);
      expect(strips.length, `at ${scrollTop}`).toBe(2);
      for (const { y, height } of strips) {
        expect(height).toBeGreaterThan(0);
        expect(y).toBeGreaterThanOrEqual(top - 0.1);
        expect(y + height).toBeLessThanOrEqual(bottom + 0.1);
      }
    }
  });

  it('paints a mark on text in a CDATA section', async () => {
    const parsed = new DOMParser().parseFromString(
      '<p xmlns="http://www.w3.org/1999/xhtml"><![CDATA[Plain words]]></p>',
      'application/xhtml+xml',
    );
    const { doc, overlayer } = await openPage('');
    doc.body.append(doc.importNode(parsed.documentElement, true));
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector('p')!.firstChild!);
    expect(range.startContainer.nodeType).toBe(Node.CDATA_SECTION_NODE);
    overlayer.add('cdata', range, record('cdata'));
    expect(painted.get('cdata')).toHaveLength(1);
  });
});
