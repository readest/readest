import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { Overlayer } from 'foliate-js/overlayer.js';
import { applyAheadMask } from '@/utils/aheadMask';

let host: HTMLElement | null = null;
afterEach(() => host?.remove());

// An EPUB page shown as the reader shows it: the overlayer covers the iframe.
const showPage = async (html: string, bg: string, scale = 1) => {
  host = document.createElement('div');
  host.style.cssText = `position:relative;width:400px;height:300px;background:${bg};transform:scale(${scale});transform-origin:0 0`;
  const frame = document.createElement('iframe');
  frame.style.cssText = 'border:0;width:100%;height:100%';
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
  frame.srcdoc = `<!doctype html><html style="--theme-bg-color:${bg}"><body style="margin:0;font:16px/1.5 Arial">${html}</body></html>`;
  host.append(frame);
  document.body.append(host);
  await loaded;
  const doc = frame.contentDocument!;
  const overlayer = new Overlayer(doc);
  host.append(overlayer.element as SVGSVGElement);
  return { doc, overlayer };
};
const cover = (doc: Document, overlayer: Overlayer, bg: string) => {
  const start = doc.createRange();
  start.setStart(doc.body, 0);
  applyAheadMask({ renderer: { getContents: () => [{ doc, index: 0, overlayer }] } }, start, 0, bg);
};
// How far the covers leave each element from its own color, at its worst pixel.
const measure = async (elements: Element[]) => {
  const shot = new Image();
  shot.src = `data:image/png;base64,${await page.screenshot({ element: host!, save: false, base64: true })}`;
  await shot.decode();
  const read = document.createElement('canvas');
  read.width = shot.width;
  read.height = shot.height;
  const ctx = read.getContext('2d')!;
  ctx.drawImage(shot, 0, 0);
  const k = shot.width / host!.offsetWidth;
  return elements.map((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const [x, y, w, h] = [left + 2, top + 2, width - 4, height - 4].map((v) => Math.round(v * k));
    const { data } = ctx.getImageData(x!, y!, w!, h!);
    return data.reduce((worst, v, i) => Math.max(worst, Math.abs(v - data[i % 4]!)), 0);
  });
};

// Text in a colored box was covered in the page's color.
it('covers text in a colored box in the color of the box', async () => {
  const { doc, overlayer } = await showPage(
    `<p id="plain">The word <code>map</code> is on a line of plain text.</p>
     <pre id="code" style="margin:0;padding:12px;background:#1e2a3a;color:#fff">const bridge = open();\nconst map = fold();</pre>
     <table style="border-spacing:0"><tr style="background:#ffe0a0">
       <td id="row" style="padding:12px">North road</td>
       <td id="cell" style="padding:12px;background:#203020;color:#fff">South road</td>
     </tr></table>`,
    '#ffffff',
    // 125% display scaling, where a CSS pixel is not a whole screen pixel.
    0.625,
  );
  const elements = ['plain', 'code', 'row', 'cell'].map((id) => doc.getElementById(id)!);
  for (const worst of await measure(elements)) expect(worst).toBeGreaterThan(100);
  cover(doc, overlayer, '#ffffff');
  for (const worst of await measure(elements)) expect(worst).toBeLessThanOrEqual(2);
});

it('leaves the read lines of a colored box visible', async () => {
  const { doc, overlayer } = await showPage(
    `<pre style="background:#1e2a3a;color:#fff">const bridge = open();\nconst map = fold();</pre>`,
    '#ffffff',
  );
  const text = doc.querySelector('pre')!.firstChild!;
  const second = doc.createRange();
  second.setStart(text, text.textContent!.indexOf('\n') + 1);
  const start = second.cloneRange();
  start.collapse(true);
  applyAheadMask(
    { renderer: { getContents: () => [{ doc, index: 0, overlayer }] } },
    start,
    0,
    '#ffffff',
  );
  const secondTop = second.getClientRects()[0]!.top;
  const patches = overlayer.element.querySelectorAll('[fill="rgb(30, 42, 58)"]');
  expect(patches.length).toBeGreaterThan(0);
  for (const patch of patches) {
    expect(Number(patch.getAttribute('y'))).toBeGreaterThanOrEqual(secondTop - 2);
  }
});
