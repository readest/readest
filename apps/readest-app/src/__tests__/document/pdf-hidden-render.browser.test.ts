import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { makePDF } from 'foliate-js/pdf.js';

// pdf.js draws a page a slice at a time, each slice in an animation frame. A
// hidden page (screen off, background tab) runs no animation frames, so a PDF
// page turn waited for the app to be shown, and Read Aloud, which reads the
// page's text layer, went silent a page or two after the screen turned off
// (readest#8533).

const TEXT = 'Read on while hidden';

const makeTextPDF = () => {
  const content = `BT /F1 24 Tf 72 700 Td (${TEXT}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
      '/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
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
  return new File([pdf], 'text.pdf', { type: 'application/pdf' });
};

type OnZoom = (opts: { doc: Document; scale: number }) => Promise<void>;
type PDFBook = {
  sections: { load: () => Promise<{ src: string; onZoom: OnZoom }> }[];
  getCover: () => Promise<Blob | null>;
  destroy: () => void;
};

let book: PDFBook;
let frame: HTMLIFrameElement | null = null;
let hidden = true;
let frameRequested = false;
const { requestAnimationFrame } = window;

const settles = (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(() => 'done'),
    new Promise((resolve) => setTimeout(() => resolve('stalled'), 3000)),
  ]);

beforeEach(async () => {
  book = (await makePDF(makeTextPDF())) as unknown as PDFBook;
  hidden = true;
  frameRequested = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  // No frame ever runs, as on a hidden page.
  window.requestAnimationFrame = () => {
    frameRequested = true;
    return 0;
  };
});

afterEach(() => {
  window.requestAnimationFrame = requestAnimationFrame;
  delete (document as { hidden?: boolean }).hidden;
  frame?.remove();
  frame = null;
  book.destroy();
});

// The page's iframe, as fixed-layout makes it from the section's blob URL.
const openPage = async () => {
  const { src, onZoom } = await book.sections[0]!.load();
  frame = document.createElement('iframe');
  await new Promise((resolve) => {
    frame!.addEventListener('load', resolve, { once: true });
    frame!.src = src;
    document.body.append(frame!);
  });
  return { doc: frame.contentDocument!, onZoom };
};

describe('PDF pages while the app is hidden (#8533)', () => {
  it('draws a page and its text layer', async () => {
    const { doc, onZoom } = await openPage();

    expect(await settles(onZoom({ doc, scale: 1 }))).toBe('done');
    expect(doc.querySelector('.textLayer')?.textContent).toContain(TEXT);
  });

  // A page turn that starts on screen asks for a frame; the screen can go off
  // before the frame runs.
  it('finishes a page that was waiting for a frame when the app hid', async () => {
    hidden = false;
    const { doc, onZoom } = await openPage();
    const rendering = onZoom({ doc, scale: 1 });
    await expect.poll(() => frameRequested).toBe(true);

    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));

    expect(await settles(rendering)).toBe('done');
    expect(doc.querySelector('.textLayer')?.textContent).toContain(TEXT);
  });

  it('draws the cover', async () => {
    expect(await settles(book.getCover())).toBe('done');
  });
});
