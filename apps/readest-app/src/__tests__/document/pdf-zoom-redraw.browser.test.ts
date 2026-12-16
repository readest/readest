import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { makePDF } from 'foliate-js/pdf.js';

// A zoom draws every loaded page again. Until then a page was shown at its old
// size in the corner of its new box, and a dozen pages drawn at once held up the
// screen as the fingers lifted.

const makeBlankPDF = () => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new File([pdf], 'blank.pdf', { type: 'application/pdf' });
};

type OnZoom = (opts: { doc: Document; scale: number }) => Promise<void>;
type PDFBook = {
  sections: { load: () => Promise<{ src: string; onZoom: OnZoom }> }[];
  destroy: () => void;
};

let book: PDFBook;
let src: string;
let onZoom: OnZoom;
let frames: HTMLIFrameElement[];
const getDoc = (i: number) => frames[i]!.contentDocument!;
const getCanvas = (i: number) => getDoc(i).querySelector<HTMLCanvasElement>('#canvas canvas')!;
const getWidth = (i: number) => getCanvas(i).getBoundingClientRect().width;

const showPages = async (positions: [left: number, top: number][], parent: Node) => {
  for (const frame of frames ?? []) frame.remove();
  frames = await Promise.all(
    positions.map(async ([left, top]) => {
      const frame = document.createElement('iframe');
      frame.style.cssText = `position: fixed; top: ${top}px; left: ${left}px; width: 400px; height: 600px`;
      const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
      frame.src = src;
      parent.appendChild(frame);
      await loaded;
      return frame;
    }),
  );
  await Promise.all(frames.map((_, i) => onZoom({ doc: getDoc(i), scale: 1 })));
};

// Three pages below each other, with the last one in the window.
beforeEach(async () => {
  book = (await makePDF(makeBlankPDF())) as unknown as PDFBook;
  ({ src, onZoom } = await book.sections[0]!.load());
  await showPages(
    [
      [0, -2000],
      [0, -1000],
      [0, 0],
    ],
    document.body,
  );
});

afterEach(() => {
  for (const frame of frames) frame.remove();
  book.destroy();
});

const zoom = (scale: number) => {
  const drawn: number[] = [];
  const before = frames.map((_, i) => getCanvas(i));
  const observers = frames.map((_, i) => {
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) if (addedNodes.length) drawn.push(i);
    });
    observer.observe(getDoc(i).querySelector('#canvas')!, { childList: true });
    return observer;
  });
  const done = Promise.all(frames.map((_, i) => onZoom({ doc: getDoc(i), scale }))).then(() => {
    for (const observer of observers) observer.disconnect();
    return drawn;
  });
  return { before, done };
};

type Page = { render: (...args: unknown[]) => { promise: Promise<void> } };
// Tells each page render as it starts, with how many are under way, by way of
// pdf.js's page class, taken from a page of another document.
const watchRenders = async (onStart: (drawing: number) => void) => {
  const { pdfjsLib } = globalThis as unknown as {
    pdfjsLib: {
      getDocument: (src: object) => {
        promise: Promise<{ getPage: (n: number) => Promise<Page> }>;
        destroy: () => void;
      };
    };
  };
  const task = pdfjsLib.getDocument({ data: new Uint8Array(await makeBlankPDF().arrayBuffer()) });
  const page = Object.getPrototypeOf(await (await task.promise).getPage(1)) as Page;
  const render = page.render;
  let drawing = 0;
  page.render = function (this: Page, ...args) {
    const renderTask = render.apply(this, args);
    onStart(++drawing);
    const done = () => drawing--;
    renderTask.promise.then(done, done);
    return renderTask;
  };
  return () => {
    page.render = render;
    task.destroy();
  };
};

describe('PDF pages drawn again for a zoom', () => {
  it('shows the last drawing at the new size until then', async () => {
    const { before, done } = zoom(2);
    expect(frames.map((_, i) => getCanvas(i))).toEqual(before);
    expect(frames.map((_, i) => getWidth(i))).toEqual([400, 400, 400]);
    await done;
    expect(before.some((canvas) => canvas.isConnected)).toBe(false);
    expect(frames.map((_, i) => getWidth(i))).toEqual([400, 400, 400]);
  });

  it('draws the page in view first, then the nearest', async () => {
    expect(await zoom(2).done).toEqual([2, 1, 0]);
  });

  it('draws one page at a time', async () => {
    let most = 0;
    const stop = await watchRenders((drawing) => {
      most = Math.max(most, drawing);
    });
    try {
      expect(await zoom(2).done).toEqual([2, 1, 0]);
    } finally {
      stop();
    }
    expect(most).toBe(1);
  });

  it('draws the page in view first beside another book', async () => {
    const pane = document.createElement('div');
    pane.style.cssText = 'position: fixed; inset: 0 auto 0 0; width: 100px';
    document.body.append(pane);
    // The first one is past the pane's edge, in the middle of the window.
    await showPages(
      [
        [100, 0],
        [-300, 0],
      ],
      pane.attachShadow({ mode: 'open' }),
    );
    expect(await zoom(2).done).toEqual([1, 0]);
    pane.remove();
  });

  it('draws only the last of several zooms', async () => {
    const first = zoom(2);
    const second = zoom(1.5);
    await first.done;
    expect(await second.done).toEqual([2, 1, 0]);
    expect(frames.map((_, i) => getWidth(i))).toEqual([300, 300, 300]);
  });

  it('goes on when a page is taken away while it waits or draws', async () => {
    let started!: () => void;
    const drawing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const stop = await watchRenders(() => started());
    try {
      const { done } = zoom(2);
      await drawing;
      // The page in view is being drawn and the next one waits.
      frames[2]!.remove();
      frames[1]!.remove();
      const width = () => getCanvas(0).width;
      await expect.poll(width, { message: 'the page left is drawn' }).toBe(400 * devicePixelRatio);
      await done;
    } finally {
      stop();
    }
  });
});
