import { expect, test } from 'vitest';
import { makePDF } from 'foliate-js/pdf.js';
import type { ViewSettings } from '@/types/book';
import { applyFixedlayoutStyles } from '@/utils/style';

// Each rotated page is drawn so that, once its /Rotate is applied, it looks
// exactly like the upright 400x300 twin that follows it: the same three lines
// and a link over the second one.
const LINES = ['First selection line', 'Second selection line', 'Third selection line'];
const LINK = [50, 205, 300, 235]; // [x0 y0 x1 y1] on the upright page

// Maps an upright-page point to the rotated page's user space.
const toUserSpace = (rotation: number, x: number, y: number) =>
  rotation === 90 ? [300 - y, x] : rotation === 180 ? [400 - x, 300 - y] : [y, 400 - x];
// Text matrix rotation (a b c d) that keeps the text upright once displayed.
const ROTATED_TEXT = { 90: '0 1 -1 0', 180: '-1 0 0 -1', 270: '0 -1 1 0' };

const makeFixture = (rotation: 90 | 180 | 270) => {
  const stream = (rotated: boolean) => {
    const body = LINES.map((line, index) => {
      const y = 240 - index * 30;
      const matrix = rotated
        ? `${ROTATED_TEXT[rotation]} ${toUserSpace(rotation, 50, y).join(' ')}`
        : `1 0 0 1 50 ${y}`;
      return `BT /F1 20 Tf ${matrix} Tm (${line}) Tj ET`;
    }).join('\n');
    return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  };
  const [ax, ay] = toUserSpace(rotation, LINK[0]!, LINK[1]!);
  const [bx, by] = toUserSpace(rotation, LINK[2]!, LINK[3]!);
  const rotatedLink = [
    Math.min(ax!, bx!),
    Math.min(ay!, by!),
    Math.max(ax!, bx!),
    Math.max(ay!, by!),
  ];
  const link = (rect: number[]) =>
    `<< /Type /Annot /Subtype /Link /Rect [${rect.join(' ')}] /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >> >>`;
  const rotatedBox = rotation === 180 ? '400 300' : '300 400';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${rotatedBox}] /Rotate ${rotation} /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R /Annots [8 0 R] >>`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R /Annots [9 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(true),
    stream(false),
    link(rotatedLink),
    link(LINK),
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
  return new File([pdf], 'rotated-selection.pdf', { type: 'application/pdf' });
};

interface PdfPage {
  load(): Promise<{
    src: string;
    onZoom(options: { doc: Document; scale: number; pageColors: undefined }): Promise<void>;
  }>;
}

const box = (rect: DOMRect) => {
  const { left, top, width, height } = rect;
  return { left, top, width, height };
};

const read = async (section: PdfPage) => {
  const iframe = document.createElement('iframe');
  const page = await section.load();
  iframe.style.cssText = 'width:400px;height:300px;border:0';
  const loaded = new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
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
    const link = doc.querySelector('.annotationLayer a');
    expect(link).not.toBeNull();
    return {
      lines: lines.map((line) => {
        const lineRange = doc.createRange();
        lineRange.selectNodeContents(line);
        return box(lineRange.getBoundingClientRect());
      }),
      link: box(link!.getBoundingClientRect()),
    };
  } finally {
    iframe.remove();
  }
};

const expectSameBox = (
  actual: ReturnType<typeof box>,
  expected: ReturnType<typeof box>,
  what: string,
) => {
  for (const key of ['left', 'top', 'width', 'height'] as const) {
    expect(actual[key], `${what} ${key}`).toBeCloseTo(expected[key], 0);
  }
};

test.each([
  90, 180, 270,
] as const)('lines up text and links on a /Rotate %i page with its upright twin', async (rotation) => {
  const book = (await makePDF(makeFixture(rotation))) as unknown as {
    sections: PdfPage[];
    destroy(): void;
  };
  try {
    const rotated = await read(book.sections[0]!);
    const upright = await read(book.sections[1]!);
    for (const [index, line] of rotated.lines.entries()) {
      expect(line.width, 'selection follows the visible line').toBeGreaterThan(line.height);
      expectSameBox(line, upright.lines[index]!, `line ${index + 1}`);
    }
    expectSameBox(rotated.link, upright.link, 'link');
  } finally {
    book.destroy();
  }
});
