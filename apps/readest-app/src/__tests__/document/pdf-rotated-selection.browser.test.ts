import { expect, test } from 'vitest';
import { makePDF } from 'foliate-js/pdf.js';
import type { ViewSettings } from '@/types/book';
import { applyFixedlayoutStyles } from '@/utils/style';

const makeFixture = () => {
  const lines = ['First selection line', 'Second selection line', 'Third selection line'];
  const stream = (rotated: boolean) => {
    const body = lines
      .map((line, index) => {
        const y = 240 - index * 30;
        const matrix = rotated ? '0 -1 1 0 ' + y + ' 350' : '1 0 0 1 50 ' + y;
        return 'BT /F1 20 Tf ' + matrix + ' Tm (' + line + ') Tj ET';
      })
      .join('\n');
    return '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream';
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Rotate 270 /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(true),
    stream(false),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += i + 1 + ' 0 obj\n' + object + '\nendobj\n';
    return offset;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 8\n0000000000 65535 f \n';
  for (const offset of offsets) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  pdf += 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return new File([pdf], 'rotated-selection.pdf', { type: 'application/pdf' });
};

interface PdfPage {
  load(): Promise<{
    src: string;
    onZoom(options: { doc: Document; scale: number; pageColors: undefined }): Promise<void>;
  }>;
}

test('matches selection geometry on rotated and upright pages with visually identical lines', async () => {
  const book = (await makePDF(makeFixture())) as unknown as {
    sections: PdfPage[];
    destroy(): void;
  };
  const read = async (section: PdfPage) => {
    const iframe = document.createElement('iframe');
    const page = await section.load();
    iframe.style.cssText = 'width:400px;height:300px;border:0';
    const loaded = new Promise((resolve) =>
      iframe.addEventListener('load', resolve, { once: true }),
    );
    iframe.src = page.src;
    document.body.append(iframe);
    try {
      await loaded;
      const doc = iframe.contentDocument!;
      applyFixedlayoutStyles(doc, {} as ViewSettings, undefined, 'PDF');
      await page.onZoom({ doc, scale: 1, pageColors: undefined });
      const lines = [...doc.querySelectorAll('.textLayer span')].filter((span) =>
        span.textContent?.trim(),
      );
      expect(lines).toHaveLength(3);
      const range = doc.createRange();
      range.setStart(lines[0]!.firstChild!, 0);
      range.setEnd(lines[2]!.firstChild!, lines[2]!.textContent!.length);
      expect(range.toString()).toContain('Second selection line');
      return lines.map((line) => {
        const lineRange = doc.createRange();
        lineRange.selectNodeContents(line);
        const { left, top, width, height } = lineRange.getBoundingClientRect();
        expect(width, 'selection follows the visible line').toBeGreaterThan(height);
        return { left, top, width, height };
      });
    } finally {
      iframe.remove();
    }
  };

  try {
    const rotated = await read(book.sections[0]!);
    const upright = await read(book.sections[1]!);
    for (const [index, line] of rotated.entries()) {
      expect(line.left).toBeCloseTo(upright[index]!.left, 0);
      expect(line.top).toBeCloseTo(upright[index]!.top, 0);
      expect(line.width).toBeCloseTo(upright[index]!.width, 0);
    }
  } finally {
    book.destroy();
  }
});
