import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import { Overlayer } from 'foliate-js/overlayer.js';

// The magnifier shown while a highlight's handle is dragged draws a copy of the
// section. The copy was made once and kept, so after the page laid out again it
// still broke its lines in the old places, and the magnifier showed other text
// than the text under the handle (readest#8622).

const TALL_IMAGE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="2000"><rect width="300" height="2000" fill="#933"/></svg>',
)}`;
const SENTENCE = 'There was nothing so very remarkable in that, nor did Alice think it so. ';
const BODY = `<p><img src="${TALL_IMAGE}" alt=""/></p>
${`<p>${SENTENCE.repeat(20)}</p>`.repeat(3)}
<p>The <span id="word">Rabbit</span> was no longer to be seen.</p>`;

// Names the failure in the assertion
const OFF = 'px between the text under the handle and the middle of the magnifier';

const OPTIONS = {
  isVertical: false,
  color: 'red',
  gap: 22,
  margin: 8,
  radius: 28,
  magnification: 1.1,
};

const makeSection = (body: string) => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><style>body { font: 16px/1.4 serif; }</style></head>
  <body>${body}</body>
</html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  return { load: () => src, unload: () => {}, size: html.length };
};

const frames = (n = 6) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
    step(n);
  });

describe.each(['scrolled', 'paginated'])('magnifier in %s mode (readest#8622)', (flow) => {
  let paginator: Renderer;

  beforeAll(async () => {
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    await frames();
    paginator.destroy();
    paginator.remove();
  });

  const open = async (onCreateOverlayer?: (event: Event) => void, body = BODY, zoom = '1') => {
    paginator = document.createElement('foliate-paginator') as Renderer;
    Object.assign(paginator.style, {
      width: '412px',
      height: '800px',
      position: 'absolute',
      left: '0',
      top: '0',
      zoom,
    });
    paginator.setAttribute('flow', flow);
    paginator.setAttribute('gap', '5%');
    paginator.setAttribute('max-column-count', '1');
    for (const side of ['top', 'right', 'bottom', 'left'])
      paginator.setAttribute(`margin-${side}`, '16px');
    if (onCreateOverlayer) paginator.addEventListener('create-overlayer', onCreateOverlayer);
    document.body.appendChild(paginator);
    paginator.open({ sections: [makeSection(body)] } as unknown as BookDoc);
    await paginator.goTo({ index: 0 });
    await frames();
    return paginator.getContents()[0]!.doc;
  };

  const center = (el: Element) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  };

  /** Drag a handle over the word; how far from the magnifier's middle the word is drawn. */
  const dragOverWord = async (doc: Document) => {
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById('word')!);
    await paginator.goTo({ index: 0, anchor: () => range });
    await frames();
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    const word = center(doc.body.querySelector('#word')!);
    paginator.showLoupe?.(frame.left + word.x, frame.top + word.y, OPTIONS);
    const loupe = doc.documentElement.lastElementChild!;
    const middle = center(loupe);
    const shown = center(loupe.querySelector('#word')!);
    paginator.hideLoupe?.();
    return Math.hypot(shown.x - middle.x, shown.y - middle.y);
  };

  it('shows the text under the handle after the side margins change', async () => {
    const doc = await open();
    expect(await dragOverWord(doc), OFF).toBeLessThan(5);

    paginator.setAttribute('margin-left', '88px');
    paginator.setAttribute('margin-right', '88px');
    await frames();
    expect(await dragOverWord(doc), OFF).toBeLessThan(5);
  }, 30000);

  it('shows the text under the handle after a tall image is fitted again', async () => {
    const doc = await open();
    expect(await dragOverWord(doc), OFF).toBeLessThan(5);

    // What the Read Aloud player does when it opens
    paginator.setAttribute('margin-bottom', '96px');
    await frames();
    expect(await dragOverWord(doc), OFF).toBeLessThan(5);
  }, 30000);

  it('shows the text under the handle after the text itself changes', async () => {
    const doc = await open();
    expect(await dragOverWord(doc), OFF).toBeLessThan(5);

    doc.querySelector('p')!.after(
      ...Array.from({ length: 3 }, () => {
        const p = doc.createElement('p');
        p.textContent = SENTENCE;
        return p;
      }),
    );
    await frames();
    expect(await dragOverWord(doc), OFF).toBeLessThan(5);
  }, 30000);

  it('breaks lines as the page does when its width has a fraction (readest#10262)', async () => {
    // Boxes as wide as a Chinese character, which don't depend on the fonts
    const style = '<style>i { display: inline-block; width: 1em; height: 1em }</style>';
    const paragraph = `<p>${'<i></i>'.repeat(320)}</p>`;
    const body = `${style}${paragraph.repeat(4)}<p><i></i><i id="word"></i></p>`;
    // A phone 1080 pixels wide at a density of 2.625 has a page of 412.19 CSS
    // pixels. Here only a zoomed page gets a fraction.
    const doc = await open(undefined, body, '1.15');
    // 20 of them just fit on a line
    const { width } = doc.querySelector('p')!.getClientRects()[0]!;
    doc.body.style.fontSize = `${(width - 0.05) / 20}px`;
    await frames();
    expect(await dragOverWord(doc), OFF).toBeLessThan(5);
  }, 30000);

  it('has no highlight over it, and keeps those around it (readest#9730)', async () => {
    const green = [0, 255, 0];
    const doc = await open((event) => {
      const { doc, attach } = (event as CustomEvent).detail;
      const overlayer = new Overlayer(doc);
      overlayer.element.style.background = 'rgb(0 255 0)';
      attach(overlayer);
    });
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById('word')!);
    await paginator.goTo({ index: 0, anchor: () => range });
    await frames();
    const host = paginator.getBoundingClientRect();
    paginator.showLoupe?.(host.left + 200, host.top + 400, OPTIONS);
    await frames();
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    const rect = doc.documentElement.lastElementChild!.getBoundingClientRect();
    const left = frame.left + rect.left;
    const right = frame.left + rect.right;
    const y = frame.top + rect.top + rect.height / 2;

    const base64 = await page.screenshot({ element: paginator, save: false });
    const bitmap = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${base64}`)).blob(),
    );
    const canvas = document.createElement('canvas');
    Object.assign(canvas, { width: bitmap.width, height: bitmap.height });
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const ratio = bitmap.width / host.width;
    const [before, first, last, after] = [left - 6, left + 6, right - 6, right + 6].map((x) =>
      Array.from(
        ctx.getImageData((x - host.left) * ratio, (y - host.top) * ratio, 1, 1).data.slice(0, 3),
      ),
    );
    paginator.hideLoupe?.();
    expect([before, after], 'the highlight beside the magnifier').toEqual([green, green]);
    expect(first, 'the left end of the magnifier').not.toEqual(green);
    expect(last, 'the right end of the magnifier').not.toEqual(green);
  }, 30000);
});
