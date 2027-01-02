import { afterEach, expect, it } from 'vitest';
import { makePDF } from 'foliate-js/pdf.js';
import type { ViewSettings } from '@/types/book';
import { applyFixedlayoutStyles } from '@/utils/style';

interface PdfPage {
  load(): Promise<{
    src: string;
    onZoom(options: { doc: Document; scale: number; pageColors: undefined }): Promise<void>;
  }>;
}

// One page of 612x792 pt with a line of text, turned by `rotation`
const makeFixture = (rotation: number) => {
  const text = 'BT /F1 20 Tf 200 400 Td (A line of text) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Rotate ${rotation} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new File([pdf], 'page.pdf', { type: 'application/pdf' });
};

let iframe: HTMLIFrameElement;
afterEach(() => iframe?.remove());

// pdf.js rounds the text layer down to whole pixels, so it ends up to a pixel
// before the page does. On an iPhone, a selection handle dragged over the page's
// edge could hit that strip, and the selection flipped to the top of the page
// (#10300).
it.each([
  0, 90, 180, 270,
])('covers a page turned by %i degrees up to its edges while text is selected', async (rotation) => {
  const book = (await makePDF(makeFixture(rotation))) as unknown as {
    sections: PdfPage[];
    destroy(): void;
  };
  try {
    const page = await book.sections[0]!.load();
    const scale = 0.6776; // 414.69 by 536.66 px
    const [w, h] = rotation % 180 ? [792, 612] : [612, 792];
    iframe = document.createElement('iframe');
    iframe.style.cssText = `position:fixed;inset:0 auto auto 0;border:0;width:${w * scale}px;height:${h * scale}px`;
    const loaded = new Promise((r) => iframe.addEventListener('load', r, { once: true }));
    iframe.src = page.src;
    document.body.append(iframe);
    await loaded;
    const doc = iframe.contentDocument!;
    applyFixedlayoutStyles(doc, {} as ViewSettings, undefined, 'PDF');
    await page.onZoom({ doc, scale, pageColors: undefined });

    const line = [...doc.querySelectorAll('.textLayer span')].find((s) => s.textContent?.trim())!;
    doc.getSelection()!.selectAllChildren(line);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // The first and last row and column of pixels
    const { innerWidth: width, innerHeight: height } = doc.defaultView!;
    const at = (x: number, y: number) => doc.elementFromPoint(x, y)?.className;
    expect({
      top: at(50, 0),
      right: at(width - 1, 50),
      bottom: at(50, height - 1),
      left: at(0, 50),
    }).toEqual({
      top: 'endOfContent',
      right: 'endOfContent',
      bottom: 'endOfContent',
      left: 'endOfContent',
    });
  } finally {
    book.destroy();
  }
});
