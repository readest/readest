import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { makePDF } from 'foliate-js/pdf.js';

// pdf.js keeps a page's decoded images until the page is cleaned up, and
// foliate-js caches 16 pages. A scanned book decodes each page to a full-size
// bitmap (about 50 MB for a 4080x3007 scan), so paging through one held ~800 MB
// and Android killed the WebView in the background (readest#8358). A page's
// images must go with the last frame showing it, and a frame removed mid-render
// must not keep the worker decoding and drawing a page no one will see.

const SIZE = 2400;
const PAGE_SIZE = 612;

// A one-page PDF filled by a SIZE x SIZE 1-bit grayscale image, the shape of a
// scanned page.
const makeScanPDF = async () => {
  const pixels = new Uint8Array((SIZE / 8) * SIZE).fill(0xf0);
  const stream = new Blob([pixels]).stream().pipeThrough(new CompressionStream('deflate'));
  const image = new Uint8Array(await new Response(stream).arrayBuffer());
  const content = `q ${PAGE_SIZE} 0 0 ${PAGE_SIZE} 0 0 cm /Im0 Do Q`;
  const objects: (string | Uint8Array)[][] = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_SIZE} ${PAGE_SIZE}] ` +
        '/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>',
    ],
    [
      `<< /Type /XObject /Subtype /Image /Width ${SIZE} /Height ${SIZE} /ColorSpace /DeviceGray ` +
        `/BitsPerComponent 1 /Filter /FlateDecode /Length ${image.length} >>\nstream\n`,
      image,
      '\nendstream',
    ],
    [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ];
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  push('%PDF-1.7\n');
  const offsets = objects.map((parts, i) => {
    const offset = length;
    push(`${i + 1} 0 obj\n`);
    parts.forEach(push);
    push('\nendobj\n');
    return offset;
  });
  const xref = length;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  offsets.forEach((offset) => push(`${String(offset).padStart(10, '0')} 00000 n \n`));
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new File(chunks as BlobPart[], 'scan.pdf', { type: 'application/pdf' });
};

type OnZoom = (opts: { doc: Document; scale: number }) => Promise<void>;
type PDFBook = {
  sections: { load: () => Promise<{ src: string; onZoom: OnZoom }> }[];
  destroy: () => void;
};

let book: PDFBook;
const frames: HTMLIFrameElement[] = [];

// The page's iframe, as fixed-layout makes it from the section's blob URL.
const openFrame = async () => {
  const { src, onZoom } = await book.sections[0]!.load();
  const frame = document.createElement('iframe');
  frames.push(frame);
  await new Promise((resolve) => {
    frame.addEventListener('load', resolve, { once: true });
    frame.src = src;
    document.body.append(frame);
  });
  return { frame, doc: frame.contentDocument!, onZoom };
};

// Full-size bitmaps of the scan, as pdf.js closes them and draws them.
const closed: ImageBitmap[] = [];
const drawn: ImageBitmap[] = [];
const isScan = (image: unknown): image is ImageBitmap =>
  image instanceof ImageBitmap && image.width === SIZE && image.height === SIZE;
const { close } = ImageBitmap.prototype;
const { drawImage } = CanvasRenderingContext2D.prototype;

beforeEach(async () => {
  closed.length = 0;
  drawn.length = 0;
  ImageBitmap.prototype.close = function (this: ImageBitmap) {
    if (isScan(this)) closed.push(this);
    close.call(this);
  };
  CanvasRenderingContext2D.prototype.drawImage = function (
    this: CanvasRenderingContext2D,
    ...args: Parameters<CanvasRenderingContext2D['drawImage']>
  ) {
    if (isScan(args[0])) drawn.push(args[0]);
    return (drawImage as (...a: unknown[]) => void).apply(this, args);
  } as CanvasRenderingContext2D['drawImage'];
  book = (await makePDF(await makeScanPDF())) as unknown as PDFBook;
});

afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
  book.destroy();
  ImageBitmap.prototype.close = close;
  CanvasRenderingContext2D.prototype.drawImage = drawImage;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('PDF page frames (#8358)', () => {
  it('releases the decoded scan when the frame showing the page goes away', async () => {
    const { frame, doc, onZoom } = await openFrame();
    await onZoom({ doc, scale: 1 });
    expect(drawn).toHaveLength(1);
    await settle();
    expect(closed).toEqual([]);

    frame.remove();
    await settle();

    expect(closed).toHaveLength(1);
    expect(closed[0]).toBe(drawn[0]);
  });

  it('keeps the scan while another frame still shows the page', async () => {
    const a = await openFrame();
    const b = await openFrame();
    await a.onZoom({ doc: a.doc, scale: 1 });
    await b.onZoom({ doc: b.doc, scale: 1 });

    a.frame.remove();
    await settle();
    expect(closed).toEqual([]);

    b.frame.remove();
    await settle();
    expect(closed).toHaveLength(1);
    expect(drawn).toContain(closed[0]);
  });

  // On the web, leaving the reader can put it in the back/forward cache, and
  // Back shows the same frames again: only a frame that goes away releases.
  it('keeps the scan of a frame put in the back/forward cache', async () => {
    const { frame, doc, onZoom } = await openFrame();
    await onZoom({ doc, scale: 1 });
    frame.contentWindow!.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    await settle();
    expect(closed).toEqual([]);

    frame.remove();
    await settle();
    expect(closed).toHaveLength(1);
  });

  it('stops drawing a page whose frame goes away mid-render', async () => {
    const { frame, doc, onZoom } = await openFrame();
    const rendering = onZoom({ doc, scale: 1 });
    frame.remove();
    await rendering;
    await settle();

    expect(drawn).toEqual([]);
  });
});
