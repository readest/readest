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

let iframe: HTMLIFrameElement;
afterEach(() => iframe?.remove());

// pdf.js rounds the text layer down to whole pixels, so it ends up to a pixel
// before the page does. On an iPhone, a selection handle dragged over the page's
// edge could hit that strip, and the selection flipped to the top of the page
// (#10300).
it('covers the page up to its edges while text is selected', async () => {
  const url = new URL('../fixtures/data/sample-alice.pdf', import.meta.url).href;
  const file = new File([await (await fetch(url)).blob()], 'alice.pdf');
  const book = (await makePDF(file)) as unknown as { sections: PdfPage[]; destroy(): void };
  try {
    const page = await book.sections[4]!.load();
    const scale = 0.6776; // 612x792 pt: 414.69 by 536.66 px
    iframe = document.createElement('iframe');
    iframe.style.cssText = `position:fixed;inset:0 auto auto 0;border:0;width:${612 * scale}px;height:${792 * scale}px`;
    const loaded = new Promise((r) => iframe.addEventListener('load', r, { once: true }));
    iframe.src = page.src;
    document.body.append(iframe);
    await loaded;
    const doc = iframe.contentDocument!;
    applyFixedlayoutStyles(doc, {} as ViewSettings, undefined, 'PDF');
    await page.onZoom({ doc, scale, pageColors: undefined });

    const layer = doc.querySelector('.textLayer')!.getBoundingClientRect();
    expect([layer.width, layer.height]).toEqual([414, 536]);
    const line = [...doc.querySelectorAll('.textLayer span')].find((s) => s.textContent?.trim())!;
    doc.getSelection()!.selectAllChildren(line);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const { innerWidth: width, innerHeight: height } = doc.defaultView!;
    const at = (x: number, y: number) => doc.elementFromPoint(x, y)?.className;
    // The last row and column of pixels
    expect(at(200, height - 1)).toBe('endOfContent');
    expect(at(width - 1, 300)).toBe('endOfContent');
  } finally {
    book.destroy();
  }
});
