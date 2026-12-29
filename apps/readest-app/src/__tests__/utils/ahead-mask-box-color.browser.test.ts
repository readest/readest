import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { Overlayer } from 'foliate-js/overlayer.js';
import { applyAheadMask } from '@/utils/aheadMask';

const SIZE = 300;
let host: HTMLElement | null = null;
afterEach(() => host?.remove());

const takePixels = async () => {
  const shot = new Image();
  shot.src = `data:image/png;base64,${await page.screenshot({ element: host!, save: false, base64: true })}`;
  await shot.decode();
  const canvas = document.createElement('canvas');
  canvas.width = shot.width;
  canvas.height = shot.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(shot, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
};
// Pixels that differ along with all those around them, so not a box edge that
// is a pixel off.
const countWrong = (a: ImageData, b: ImageData) => {
  const { width, height } = a;
  const differs = new Uint8Array(width * height);
  for (let i = 0; i < a.data.length; i++)
    if (Math.abs(a.data[i]! - b.data[i]!) > 12) differs[i >> 2] = 1;
  let wrong = 0;
  for (let i = width + 1; i < differs.length - width - 1; i++) {
    let all = 1;
    for (const row of [i - width, i, i + width])
      all &= differs[row - 1]! & differs[row]! & differs[row + 1]!;
    wrong += all;
  }
  return wrong;
};

// Shows a page as the reader does, with an overlayer over its iframe, while the
// first word of #now is read. The reader has its look before the page loads, as
// older Chromium doesn't update a loaded page when the reader turns dark.
const readPage = async (html: string, reader = 'background:#fff4e7') => {
  host = document.createElement('div');
  host.style.cssText = `position:relative;width:${SIZE}px;height:${SIZE}px;${reader}`;
  const frame = document.createElement('iframe');
  frame.style.cssText = 'border:0;width:100%;height:100%';
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
  // The letters are set apart, as in some fonts the ink of the word being read
  // ends right where the first cover starts.
  frame.srcdoc = `<!doctype html><body style="margin:0;font:16px/1.5 Arial;letter-spacing:1px">${html}</body>`;
  host.append(frame);
  document.body.append(host);
  await loaded;
  const doc = frame.contentDocument!;
  const overlayer = new Overlayer(doc);
  host.append(overlayer.element as SVGSVGElement);
  const text = doc.getElementById('now')!.firstChild as Text;
  const sentence = doc.createRange();
  sentence.selectNodeContents(text);
  const word = sentence.cloneRange();
  word.setEnd(text, text.data.indexOf(' '));
  const view = { renderer: { getContents: () => [{ doc, index: 0, overlayer }] } };
  return {
    doc,
    overlayer,
    cover: () => {
      applyAheadMask(view, sentence, 0, '#fff4e7');
      applyAheadMask(view, word, 0, '#fff4e7', { sentenceRange: sentence });
    },
    // The same page with the unread text not drawn at all.
    takeExpected: async () => {
      const unread = doc.createRange();
      unread.setStart(text, word.endOffset);
      unread.setEnd(doc.body, doc.body.childNodes.length);
      const view = doc.defaultView as Window & typeof globalThis;
      view.CSS.highlights.set('unread', new view.Highlight(unread));
      const style = doc.createElement('style');
      style.textContent = '::highlight(unread){color:transparent} img{visibility:hidden}';
      doc.head.append(style);
      overlayer.element.style.display = 'none';
      const expected = await takePixels();
      overlayer.element.style.display = '';
      style.remove();
      return expected;
    },
  };
};

const GRAY = 'background:#ccc';
const BLUE = 'background:#1e2a3a;color:#fff';
const IMAGE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><circle cx="30" cy="20" r="15"/></svg>')}`;
const PAGES = {
  'a code block that is being read': `<pre style="${BLUE};padding:9px">const bridge = open();\n<span id="now">const map = fold();</span>\nclose(map);</pre><p>Plain text</p>`,
  'the next cell, beside the cell that is being read': `<table style="border-spacing:0"><tr><td id="now" style="padding:0">North road</td><td style="${BLUE};padding:0">South road</td></tr></table>`,
  'see-through boxes, one in the other': `<p id="now">The road bends.</p><div style="${BLUE}"><p style="background:rgba(90,200,150,.4)">East <b style="background:rgba(90,200,150,.4)">road</b> and bridge</p></div>`,
  'rows, but not the gaps between their cells': `<p id="now">The road bends.</p><table style="border-spacing:8px;${BLUE}"><tr style="${GRAY}"><td style="padding:0">North road</td><td style="padding:0">South road</td></tr></table>`,
  'a float that lies over another box': `<p id="now">The road bends.</p><div style="float:right;width:50%;${BLUE}">East road and bridge</div><div style="${GRAY}">North road and garden</div>`,
  'a wide table, but only in the frame it scrolls in': `<p id="now">The road bends.</p><div style="width:120px;overflow:hidden"><table style="width:280px;border-spacing:0;${GRAY}"><tr><td>North road</td><td style="${BLUE}">South road</td></tr></table></div>`,
  'a box that sticks out of one of the same color': `<p id="now">The road bends.</p><p style="margin:20px 0;line-height:10px;${BLUE}"><span style="padding:12px 0;${BLUE}">North road</span></p>`,
  'a float before the text that is being read': `<div style="float:right;width:50%;height:90px;${BLUE}"></div><p id="now" style="margin:0;text-align:right">North road and South road and garden</p>`,
  'nothing, where a box is hidden': `<p id="now">The road bends.</p><p style="visibility:hidden;${BLUE}">North road</p><div style="opacity:0"><p style="${BLUE}">South road</p></div><p>Plain text</p>`,
  'a faded box, with a box in it': `<p id="now">The road bends.</p><div style="opacity:.15;${BLUE}">North road <b style="background:#e8b04a">and South</b> road</div>`,
  'a faded box in a faded one': `<p id="now">The road bends.</p><div style="opacity:.5;${GRAY}"><p style="opacity:.4;${BLUE}">North road</p></div>`,
  'a faded row': `<p id="now">The road bends.</p><table style="border-spacing:8px;${GRAY}"><tr style="opacity:.3;${BLUE}"><td>North road</td><td>South road</td></tr></table>`,
  'a faded cell in a row with a color': `<p id="now">The road bends.</p><table style="border-spacing:8px"><tr style="${BLUE}"><td style="opacity:.3;background:#e8b04a">North road</td><td>South road</td></tr></table>`,
  'a faded box that lies over the next one': `<p id="now">The road bends.</p><p style="margin:0 0 -24px;opacity:.5;${BLUE}">North road</p><p style="margin:0;${GRAY}">South road and garden</p>`,
  'a box with a higher z-index than the next one': `<p id="now">The road bends.</p><div style="position:relative;z-index:2;${BLUE}">North road</div><div style="position:relative;z-index:1;margin-top:-12px;${GRAY}">South road</div>`,
  'a raised box in a positioned one, over the next box': `<p id="now">The road bends.</p><div style="position:relative"><p style="position:relative;z-index:10;margin:0;${BLUE}">North road</p></div><p style="position:relative;z-index:1;margin:-12px 0 0;padding-top:20px;${GRAY}">South road</p>`,
  'a raised box that stays in its own group': `<p id="now">The road bends.</p><div style="position:relative;z-index:0"><p style="position:relative;z-index:10;margin:0;${BLUE}">North road</p></div><p style="position:relative;z-index:1;margin:-12px 0 0;padding-top:20px;${GRAY}">South road</p>`,
  'a box that lies under the text flow': `<p id="now">The road bends.</p><p style="margin:0;${GRAY}">North road</p><p style="position:relative;z-index:-1;margin:-12px 0 0;padding-top:20px;${BLUE}">South road</p>`,
  'a color that stops at the padding': `<p id="now">The road bends.</p><p style="padding:20px;text-indent:-20px;background-clip:content-box;background-color:#1e2a3a">North road</p>`,
  'a box under the clear border of its frame': `<p id="now">The road bends.</p><div style="overflow:hidden;border:20px solid transparent"><p style="margin:0 -20px;${BLUE}">North road</p></div>`,
  'an image with a color of its own': `<p id="now">The road bends.</p><div style="${GRAY}"><img src="${IMAGE}" style="background:#fff"> North road</div>`,
};

// The covers were in the color of the page, whatever box the text was in.
it.each(Object.entries(PAGES))('gives covers the color of %s', async (_, html) => {
  const { cover, takeExpected } = await readPage(html);
  const expected = await takeExpected();
  expect(countWrong(await takePixels(), expected)).toBeGreaterThan(0);
  cover();
  expect(countWrong(await takePixels(), expected)).toBe(0);
});

it('leaves out a color that is only in the letters', async () => {
  const { doc, cover, takeExpected } = await readPage(
    `<p id="now">The road bends.</p><p id="next" style="background:#c03030;background-clip:text;color:transparent">North road</p>`,
  );
  cover();
  const covered = await takePixels();
  doc.getElementById('next')!.style.visibility = 'hidden';
  expect(countWrong(covered, await takeExpected())).toBe(0);
});

// A fixed-layout page keeps the look the book gives it. Without a background it
// shows the reader, or white in a dark one, as the browser then fills the page.
it.each([
  ['the theme', 'background:#f1e8d0'],
  ['the strip it scrolls in', 'background:#d8ccb0'],
  ['a dark reader', 'background:#222;color-scheme:dark'],
])('gives covers the color of a fixed-layout page over %s', async (_, reader) => {
  const { cover, takeExpected } = await readPage(
    '<style id="fixed-layout-styles">html{--theme-bg-color:#f1e8d0;color-scheme:light}</style><p id="now">The road bends past a garden.</p>',
    reader,
  );
  const expected = await takeExpected();
  cover();
  expect(countWrong(await takePixels(), expected)).toBe(0);
});

// A theme or Override Book Color changes the boxes of a loaded section, and the
// overlayer then draws the covers again by itself.
it('follows a box that is restyled', async () => {
  const { doc, overlayer, cover, takeExpected } = await readPage(
    `<p id="now">The road bends.</p><pre style="${BLUE};padding:9px">const map = fold();</pre>`,
  );
  cover();
  doc.querySelector('pre')!.style.background = '#8fbc8f';
  overlayer.redraw();
  expect(countWrong(await takePixels(), await takeExpected())).toBe(0);
});

it('follows a box that is restyled when the text after it goes', async () => {
  const { doc, overlayer, cover, takeExpected } = await readPage(
    `<p id="now" style="${BLUE}">The road bends past a garden.</p><p id="next">North road</p>`,
  );
  cover();
  doc.getElementById('now')!.style.background = '#8fbc8f';
  doc.getElementById('next')!.style.display = 'none';
  overlayer.redraw();
  expect(countWrong(await takePixels(), await takeExpected())).toBe(0);
});

// Syntax highlighting puts new text in a code block, also in the one being read.
it('follows a box whose text is replaced', async () => {
  const { doc, overlayer, cover } = await readPage(
    `<pre style="${BLUE};padding:9px"><span id="now">const map = fold();</span></pre><p>Plain text</p>`,
  );
  cover();
  const pre = doc.querySelector('pre')!;
  pre.textContent = 'const map = fold();';
  overlayer.redraw();
  const covered = await takePixels();
  overlayer.element.style.display = 'none';
  doc.querySelectorAll<HTMLElement>('pre, p').forEach((el) => (el.style.color = 'transparent'));
  expect(countWrong(covered, await takePixels())).toBe(0);
});

// Custom Reader UI CSS can dim the unread text instead of hiding it (#9994).
it('dims the unread text evenly by a variable', async () => {
  const { cover } = await readPage(
    `<p><span id="now">The road bends past a garden and over a bridge to the north.</span> The south road ends at a mill. <span style="${BLUE}">East road</span></p>`,
  );
  const shown = await takePixels();
  cover();
  const hidden = await takePixels();
  host!.style.setProperty('--overlayer-ahead-mask-opacity', '0.5');
  const dimmed = await takePixels();
  expect(countWrong(shown, hidden)).toBeGreaterThan(0);
  // Halfway everywhere, also where two covers overlap.
  const wrong = dimmed.data.filter(
    (value, i) => Math.abs(value - (shown.data[i]! + hidden.data[i]!) / 2) > 12,
  );
  expect(wrong).toHaveLength(0);
});

// Images, math and ruby are covered on their own, apart from the text. What a
// wide table's frame cuts off must not be covered on the page beside it.
const IN_FRAME = (content: string, after = '') =>
  `<p id="now">The road bends.</p><div id="box" style="width:120px;margin:0 60px;overflow:auto"><table style="width:500px;border-spacing:0"><tr><td style="width:200px;padding:0 0 0 100px">${content}</td><td>${after}</td></tr></table></div>`;

it.each([
  [
    'an image',
    `<img class="media" src="${IMAGE}" style="display:block;width:60px;height:40px">`,
    'South road',
  ],
  [
    'a ruby annotation',
    '<ruby>road<rt class="media" style="font-size:16px">annotation</rt></ruby>',
    'South road',
  ],
  [
    'math',
    '<math><mtext>road</mtext><mspace class="media" width="60px" height="40px"></mspace></math>',
    'South road',
  ],
  // Nothing else is unread: the mask must last while it is out of view.
  ['a lone canvas', '<canvas class="media" width="60" height="40"></canvas>', ''],
])('covers %s in the frame it scrolls in, and only there', async (_, content, after) => {
  const { doc, overlayer, cover } = await readPage(IN_FRAME(content, after));
  const box = doc.getElementById('box')!;
  const media = doc.querySelector('.media')!;
  const { left, right, top } = box.getBoundingClientRect();
  box.scrollLeft = 300;
  cover();
  const seen: number[] = [];
  for (const scrollLeft of [300, 130, 0]) {
    box.scrollLeft = scrollLeft;
    overlayer.redraw();
    const covers = [...overlayer.element.querySelectorAll('rect')]
      .map((el) => el.getBBox())
      .filter((b) => b.y + b.height > top && b.width > 0);
    // A cover is rounded out to whole pixels.
    for (const b of covers) {
      expect(b.x, `left at ${scrollLeft}`).toBeGreaterThanOrEqual(left - 1);
      expect(b.x + b.width, `right at ${scrollLeft}`).toBeLessThanOrEqual(right + 1);
    }
    const m = media.getBoundingClientRect();
    const from = Math.max(m.left, left);
    const to = Math.min(m.right, right);
    if (from >= to) continue;
    seen.push(scrollLeft);
    for (let x = from + 1; x < to; x += 2) {
      for (let y = m.top + 1; y < m.bottom; y += 2) {
        const covered = covers.some(
          (b) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height,
        );
        expect(covered, `${x},${y} at ${scrollLeft}`).toBe(true);
      }
    }
  }
  expect(seen.length, 'offsets that show it').toBeGreaterThan(0);
  expect(seen, 'out of view at first').not.toContain(300);
});

it('covers an image placed outside the box it is written in', async () => {
  const { doc, overlayer, cover } = await readPage(
    IN_FRAME(
      `<img src="${IMAGE}" style="position:absolute;left:200px;top:120px;width:40px;height:40px">`,
      'South road',
    ),
  );
  cover();
  const { left, right, top, bottom } = doc.querySelector('img')!.getBoundingClientRect();
  const boxes = [...overlayer.element.querySelectorAll('rect')].map((el) => el.getBBox());
  const over = boxes.some(
    (b) => b.x <= left && b.x + b.width >= right && b.y <= top && b.y + b.height >= bottom,
  );
  expect(over, 'a cover over the image').toBe(true);
});
