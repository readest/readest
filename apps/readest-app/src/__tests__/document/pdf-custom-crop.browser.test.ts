import { afterEach, expect, it, vi } from 'vitest';

import 'foliate-js/fixed-layout.js';
import { DocumentLoader } from '@/libs/document';
import { originalPageRect } from '@/app/reader/utils/pageMargins';
import { measurePreviewInsets } from '@/app/reader/utils/pdfCrop';
import { bindSplitPages, splitWidePage } from '@/app/reader/utils/splitWidePages';
import {
  getPDFPage,
  LONG_EDGE,
  withCustomPDFCrop,
  withTrimmedPDFMargins,
} from '@/app/reader/utils/trimPDFMargins';
import type { PDFCrop } from '@/types/book';
import type { FoliateView, Renderer } from '@/types/view';

// A page preview is encoded in idle time, which a busy CI runner may not have. Encode at once.
vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
  this: HTMLCanvasElement,
  callback,
  type,
  quality,
) {
  const [head, data] = this.toDataURL(type, quality).split(',');
  const bytes = Uint8Array.from(atob(data!), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: head!.slice('data:'.length, -';base64'.length) });
  queueMicrotask(() => callback(blob));
});

let renderer: (Renderer & { destroy(): void }) | null = null;
let view: FoliateView | null = null;

afterEach(() => {
  view?.close();
  view?.remove();
  view = null;
  renderer?.destroy();
  renderer?.remove();
  renderer = null;
  localStorage.clear();
});

const openAlice = async () => {
  const url = new URL('../fixtures/data/sample-alice.pdf', import.meta.url);
  return (await new DocumentLoader(new File([await (await fetch(url)).blob()], 'alice.pdf')).open())
    .book;
};

const crop: PDFCrop = {
  enabled: true,
  top: 0.1,
  right: 0.05,
  bottom: 0.15,
  left: 0.2,
  mirror: true,
};

// #4021: a scanned book has its text in the same place on every page, and its binding
// on alternate sides. The reader picks the area once; odd pages get it mirrored.
it('shows the chosen area of each page, mirrored on odd pages, with its text over it', async () => {
  const book = await openAlice();
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.style.cssText = 'width: 390px; height: 844px';
  document.body.append(r);
  try {
    withCustomPDFCrop(r, crop);
    await r.open(book);
    for (const [index, left, right] of [
      [2, crop.left, crop.right],
      [3, crop.right, crop.left],
    ] as const) {
      await r.goTo({ index });
      const { doc } = r.getContents().find((content) => content.index === index)!;
      const page = getPDFPage(doc)!;
      expect(page.crop!.left / page.width).toBeCloseTo(left);
      expect(page.crop!.width / page.width).toBeCloseTo(1 - crop.left - crop.right);
      expect(page.crop!.top / page.height).toBeCloseTo(crop.top);

      // The whole sheet, in the frame's own coordinates, sits that far out of view.
      const { clientWidth, clientHeight } = doc.documentElement;
      const frame = doc.defaultView!.frameElement!;
      const sheet = originalPageRect(frame, new DOMRect(0, 0, clientWidth, clientHeight));
      const shown = 1 - left - right;
      expect(sheet.left).toBeCloseTo((-left / shown) * clientWidth, 0);
      expect(sheet.width).toBeCloseTo(clientWidth / shown, 0);

      // The canvas and the text over it move together.
      const canvas = doc.querySelector('#canvas canvas')!.getBoundingClientRect();
      expect(Math.abs(canvas.left - sheet.left)).toBeLessThan(1.5);
      expect(Math.abs(canvas.top - sheet.top)).toBeLessThan(1.5);
      const text = doc.querySelector('.textLayer')!.getBoundingClientRect();
      expect(Math.abs(text.left - canvas.left)).toBeLessThan(1.5);
    }
  } finally {
    await Promise.allSettled([r.preparePageTurn!(false), r.preparePageTurn!(true)]);
    await book.destroy?.();
  }
});

/** A PDF of 400×600 pages, each with black boxes given as [x, y from the top, width, height]. */
const openScan = async (pages: number[][][]) => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + 2 * i} 0 R`).join(' ')}] >>`,
    ...pages.flatMap((boxes, i) => {
      const ink = boxes.map(([x, y, w, h]) => `${x} ${600 - y! - h!} ${w} ${h} re f`).join('\n');
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Contents ${4 + 2 * i} 0 R >>`,
        `<< /Length ${ink.length} >>\nstream\n${ink}\nendstream`,
      ];
    }),
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((obj, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return (await new DocumentLoader(new File([pdf], 'scan.pdf', { type: 'application/pdf' })).open())
    .book;
};

// A scanner's dark edge hides the white margins from trimming. The area the reader chose
// leaves it out, on alternate sides, and trimming goes on from there, page by page.
it('trims the white margins left inside the chosen area', async () => {
  const book = await openScan([
    [
      [0, 0, 20, 600],
      [120, 100, 180, 350],
    ],
    [
      [380, 0, 20, 600],
      [100, 200, 160, 200],
    ],
    // Nothing but the edge: the area stays as it is.
    [[0, 0, 20, 600]],
    // Only a page number, near the bottom of the area.
    [
      [380, 0, 20, 600],
      [190, 550, 10, 10],
    ],
  ]);
  const r = document.createElement('foliate-fxl') as unknown as NonNullable<typeof renderer>;
  renderer = r;
  r.style.cssText = 'width: 390px; height: 844px';
  document.body.append(r);
  const area = { enabled: true, top: 0.05, right: 0.05, bottom: 0.05, left: 0.1, mirror: true };
  try {
    await r.open(withTrimmedPDFMargins(book, r, area));
    const shown = async (index: number) => {
      await r.goTo({ index });
      const { doc } = r.getContents().find((content) => content.index === index)!;
      const { left, top, width, height } = getPDFPage(doc)!.crop!;
      return [left, top, left + width, top + height];
    };
    const near = (actual: number[], expected: number[]) =>
      expected.forEach((edge, i) => {
        // Trimming leaves a few pixels of the preview, of which there are 2.56 to a point.
        expect(Math.abs(actual[i]! - edge), `${actual} for ${expected}`).toBeLessThan(2.5);
      });
    near(await shown(0), [120, 100, 300, 450]);
    near(await shown(1), [100, 200, 260, 400]);
    near(await shown(2), [40, 30, 380, 570]);

    // A quarter of the page is kept, and nothing from outside the area.
    const [left, top, right, bottom] = await shown(3);
    expect(right! - left!).toBeCloseTo(100);
    expect(bottom! - top!).toBeCloseTo(150);
    expect(left).toBeGreaterThanOrEqual(20);
    expect(right).toBeLessThanOrEqual(360);
    expect(bottom).toBeGreaterThanOrEqual(560);
    expect(bottom).toBeLessThanOrEqual(570);
  } finally {
    await Promise.allSettled([r.preparePageTurn!(false), r.preparePageTurn!(true)]);
    await book.destroy?.();
  }
});

// The crop starts from where Trim White Margins finds the text.
it('measures where the text of a page preview is, as fractions of the page', async () => {
  const book = await openAlice();
  try {
    const image = await createImageBitmap((await book.getPageThumbnail!(3, LONG_EDGE))!);
    const insets = measurePreviewInsets(image)!;
    image.close();
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      expect(insets[side]).toBeGreaterThan(0.02);
      expect(insets[side]).toBeLessThan(0.5);
    }
  } finally {
    await book.destroy?.();
  }
});

// A wide scanned spread (500×300, with 50pt side margins around two 200pt pages) crops to
// 400×240 first, and Split Wide Pages then steps through the two 200×240 halves.
it('feeds the chosen crop into Split Wide Pages on a wide two-page scan', async () => {
  await import('foliate-js/view.js');
  const stream =
    'BT /F1 12 Tf 70 150 Td (Left page) Tj ET BT /F1 12 Tf 270 150 Td (Right page) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 300] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((obj, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;

  const file = new File([pdf], 'wide-scan.pdf', { type: 'application/pdf' });
  const { book } = await new DocumentLoader(file).open();
  const v = document.createElement('foliate-view') as unknown as FoliateView;
  view = v;
  v.style.cssText = 'display:block;width:390px;height:720px';
  document.body.append(v);
  try {
    withCustomPDFCrop(v, {
      enabled: true,
      top: 0.1,
      right: 0.1,
      bottom: 0.1,
      left: 0.1,
      mirror: false,
    });
    await v.open(book);
    v.renderer.setAttribute('spread', 'none');
    v.addEventListener('load', (event) => {
      const { doc, index } = (event as CustomEvent).detail;
      splitWidePage(doc, book, v.renderer, index, getPDFPage(doc)?.crop);
    });
    bindSplitPages(v, 'wide-scan');
    await v.renderer.goTo({ index: 0 });

    // A lone page has an empty one beside it.
    const { doc } = v.renderer.getContents().find((content) => content.index === 0)!;
    const viewport = () => doc.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content;
    // Half of the 400×240 cropped spread is 200×240.
    expect(viewport()).toBe('width=200,height=240');
    expect(v.renderer.atEnd).toBe(false);
    await v.renderer.next();
    expect(v.renderer.atEnd).toBe(true);
  } finally {
    await book.destroy?.();
  }
});
