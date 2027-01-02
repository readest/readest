import { afterEach, expect, it, vi } from 'vitest';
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
afterEach(() => iframe?.remove());

// In a justified PDF each word of a line, and each space, can be a text run of
// its own. A press on any word but the first then selected from the start of the
// line to the finger on an iPhone (#10300). With the spaces not selectable, iOS
// picks the word. No test here can press like a finger on an iPhone, so this one
// checks which runs the rule for iOS takes, and when.
it('keeps the spaces between one-word runs out of a press, until the word is selected', async () => {
  const response = await fetch(new URL('../fixtures/data/sample-paper.pdf', import.meta.url));
  const file = new File([await response.arrayBuffer()], 'sample-paper.pdf');
  const book = (await makePDF(file)) as unknown as PDFBook;
  try {
    const page = await book.sections[0]!.load();
    iframe = document.createElement('iframe');
    iframe.style.cssText = 'width:612px;height:792px;border:0';
    const loaded = new Promise((r) => iframe!.addEventListener('load', r, { once: true }));
    iframe.src = page.src;
    document.body.append(iframe);
    await loaded;
    const doc = iframe.contentDocument!;
    await page.onZoom({ doc, scale: 1, pageColors: undefined });

    const rules = [...doc.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .filter((rule) => rule.cssText.startsWith('@supports (-webkit-touch-callout: none)'))
      .flatMap((rule) => [...(rule as CSSSupportsRule).cssRules] as CSSStyleRule[]);
    expect(rules).toHaveLength(1);
    const unselectable = () => [...doc.querySelectorAll(rules[0]!.selectorText)];

    const runs = [...doc.querySelectorAll('.textLayer > span:not(.endOfLine)')];
    const spaces = runs.filter((run) => !run.textContent!.trim());
    const word = runs.find((run) => run.textContent === 'related')!;
    expect(spaces.length).toBeGreaterThan(50);
    const { left: clientX, top: clientY } = word.getBoundingClientRect();
    const press = (pointerType: string) =>
      word.dispatchEvent(
        new PointerEvent('pointerdown', { pointerType, clientX, clientY, bubbles: true }),
      );
    const lift = () => word.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));

    press('mouse');
    expect(unselectable()).toEqual([]);
    lift();
    press('touch');
    expect(unselectable()).toEqual(spaces);
    // iOS can pick the word just after the finger is lifted
    lift();
    expect(unselectable()).toEqual(spaces);

    doc.getSelection()!.selectAllChildren(word);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(unselectable()).toEqual([]);
    // Another word, pressed while this one is selected until after the lift
    press('touch');
    lift();
    expect(unselectable()).toEqual(spaces);
    doc.getSelection()!.selectAllChildren(runs[0]!);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(unselectable()).toEqual([]);
    // A tap with two fingers inside the selection leaves it as it is
    press('touch');
    lift();
    lift();
    await new Promise((resolve) => setTimeout(resolve, 200));
    press('touch');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(unselectable()).toEqual(spaces);
    lift();
    await vi.waitFor(() => expect(unselectable()).toEqual([]));
    // A mouse on an iPad, after a tap that selected nothing
    doc.getSelection()!.removeAllRanges();
    press('touch');
    lift();
    press('mouse');
    expect(unselectable()).toEqual([]);
    press('pen');
    expect(unselectable()).toEqual(spaces);
  } finally {
    book.destroy();
  }
});
