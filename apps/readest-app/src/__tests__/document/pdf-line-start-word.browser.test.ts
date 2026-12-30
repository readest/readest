import { afterEach, expect, it } from 'vitest';
import { server, userEvent } from 'vitest/browser';
import { makePDF } from 'foliate-js/pdf.js';

type PDFBook = {
  sections: {
    load: () => Promise<{
      src: string;
      onZoom: (options: { doc: Document; scale: number; pageColors: undefined }) => Promise<void>;
    }>;
  }[];
  destroy: () => void;
};

let iframe: HTMLIFrameElement | null = null;
afterEach(() => {
  iframe?.remove();
  iframe = null;
});

// foliate-js wraps each line's <br> in a span placed at the line's end
// (#7505), for Chromium. In WebKit, the engine of the iOS and macOS apps, that
// made a press on the first word of a line select from the end of the line
// above ("in\nearlier"). A Mac is fine again with an empty box after the <br>
// (#8892), an iPhone only without the wrapping. No test here can press like a
// finger on an iPhone, so this one also checks that WebKit gets none.
it('selects only the word that starts a line of a rendered PDF page', async () => {
  const response = await fetch(new URL('../fixtures/data/sample-paper.pdf', import.meta.url));
  const file = new File([await response.arrayBuffer()], 'sample-paper.pdf', {
    type: 'application/pdf',
  });
  const book = (await makePDF(file)) as unknown as PDFBook;
  try {
    const page = await book.sections[0]!.load();
    iframe = document.createElement('iframe');
    iframe.style.cssText = 'width:612px;height:792px;border:0';
    const loaded = new Promise((resolve) =>
      iframe!.addEventListener('load', resolve, { once: true }),
    );
    iframe.src = page.src;
    document.body.append(iframe);
    await loaded;
    const doc = iframe.contentDocument!;
    await page.onZoom({ doc, scale: 1, pageColors: undefined });

    // The first word of lines that follow a line break.
    const breaks = [...doc.querySelectorAll('.textLayer br')];
    const wrapped = breaks.filter((br) => br.closest('.endOfLine'));
    expect(wrapped).toHaveLength(server.browser === 'webkit' ? 0 : breaks.length);
    const words = breaks
      .flatMap((br) => {
        const line = (br.closest('.endOfLine') ?? br).nextElementSibling;
        const text = line && doc.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode();
        const word = text && /^[A-Za-z]{3,}\b/.exec(text.textContent!);
        if (!word) return [];
        const range = doc.createRange();
        range.setStart(text, 0);
        range.setEnd(text, word[0].length);
        const rect = range.getBoundingClientRect();
        return [{ word: word[0], x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }];
      })
      .slice(0, 8);
    expect(words).toHaveLength(8);

    const selection = doc.getSelection()!;
    const selected: string[] = [];
    for (const { x, y } of words) {
      selection.removeAllRanges();
      await userEvent.dblClick(iframe, { position: { x, y }, force: true });
      selected.push(selection.toString());
    }
    expect(selected).toEqual(words.map(({ word }) => word));
  } finally {
    book.destroy?.();
  }
}, 30000);
