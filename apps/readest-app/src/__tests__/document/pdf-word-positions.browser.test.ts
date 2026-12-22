import { afterEach, expect, it } from 'vitest';
import { makePDF } from 'foliate-js/pdf.js';
import { Overlayer } from 'foliate-js/overlayer.js';
import * as CFI from 'foliate-js/epubcfi.js';

type PDFBook = {
  sections: {
    load: () => Promise<{
      src: string;
      onZoom: (options: { doc: Document; scale: number; pageColors: undefined }) => Promise<void>;
    }>;
    createDocument: () => Promise<Document>;
  }[];
  destroy: () => void;
};

// One line in Helvetica with the letters of its first word 1.5pt further apart.
// pdf.js stretches the line's stand-in text evenly, which put "second" to the
// left of where it is drawn.
const LINE = 'first second third';
const CONTENT = 'BT /F1 20 Tf 50 100 Td 1.5 Tc (first) Tj 0 Tc ( second third) Tj ET';
const PDF = `%PDF-1.4
1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj
2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj
3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>> endobj
4 0 obj <</Length ${CONTENT.length}>> stream
${CONTENT}
endstream endobj
5 0 obj <</Type /Font /Subtype /Type1 /BaseFont /Helvetica>> endobj
trailer <</Root 1 0 R>>
%%EOF`;

// Where each word starts and ends, from the widths of Helvetica
const WORDS: Record<string, [number, number]> = {
  first: [50, 88.22],
  second: [95.28, 159.76],
  third: [165.32, 204.22],
};

let iframe: HTMLIFrameElement | null = null;
afterEach(() => {
  iframe?.remove();
  iframe = null;
});

const rangeOf = (doc: Document, word: string) => {
  const walker = doc.createTreeWalker(doc.querySelector('.textLayer')!, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const start = node.textContent!.indexOf(word);
    if (start < 0) continue;
    const range = doc.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + word.length);
    return range;
  }
  throw new Error(`"${word}" is not in one text node`);
};

it('puts the words of a PDF line where the page draws them', async () => {
  const file = new File([PDF], 'words.pdf', { type: 'application/pdf' });
  const book = (await makePDF(file)) as unknown as PDFBook;
  try {
    const page = await book.sections[0]!.load();
    iframe = document.createElement('iframe');
    iframe.style.cssText = 'width:600px;height:400px;border:0';
    const loaded = new Promise((resolve) =>
      iframe!.addEventListener('load', resolve, { once: true }),
    );
    iframe.src = page.src;
    document.body.append(iframe);
    await loaded;
    const doc = iframe.contentDocument!;

    for (const scale of [1, 2]) {
      await page.onZoom({ doc, scale, pageColors: undefined });
      for (const [word, [start, end]] of Object.entries(WORDS)) {
        const { left, right } = rangeOf(doc, word).getBoundingClientRect();
        expect(Math.abs(left / scale - start), `start of "${word}" at ${scale}x`).toBeLessThan(1);
        expect(Math.abs(right / scale - end), `end of "${word}" at ${scale}x`).toBeLessThan(1);
      }
    }
    expect(doc.querySelector('.textLayer')!.textContent).toBe(LINE);

    // A mark is still drawn as one shape for the line, also when it ends in a
    // space, which WebKit gives a box of its own.
    const overlayer = new Overlayer(doc);
    for (const [last, length] of [
      ['third', 5],
      ['first', 6],
    ] as const) {
      const range = doc.createRange();
      range.setStart(rangeOf(doc, 'first').startContainer, 0);
      range.setEnd(rangeOf(doc, last).endContainer, length);
      overlayer.add('outline', range, Overlayer.outline);
      expect(overlayer.element.querySelectorAll('rect'), `mark to "${last}"`).toHaveLength(1);
    }

    // Positions are the same in the off-screen copy, which has plain lines.
    const copy = await book.sections[0]!.createDocument();
    for (const word of Object.keys(WORDS)) {
      const cfi = CFI.fromRange(rangeOf(doc, word));
      expect(CFI.fromRange(rangeOf(copy, word))).toBe(cfi);
      expect(CFI.toRange(copy, CFI.parse(cfi)).toString()).toBe(word);
      expect(CFI.toRange(doc, CFI.parse(cfi)).toString()).toBe(word);
    }
  } finally {
    book.destroy?.();
  }
});
