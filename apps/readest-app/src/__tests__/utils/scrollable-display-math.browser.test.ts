import { describe, it, expect, afterEach } from 'vitest';
import type { ViewSettings } from '@/types/book';
import { getStyles } from '@/utils/style';
import {
  applyScrollableStyle,
  findScrollableBox,
  shouldTableScrollConsumeTouch,
  shouldTableScrollConsumeWheel,
  SCROLL_WRAPPER_CLASS,
  SCROLL_WRAPPER_FIT_CLASS,
} from '@/utils/scrollable';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_SCREEN_CONFIG,
} from '@/services/constants';

const viewSettings = {
  ...DEFAULT_BOOK_FONT,
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_BOOK_LANGUAGE,
  ...DEFAULT_VIEW_CONFIG,
  ...DEFAULT_TTS_CONFIG,
  ...DEFAULT_TRANSLATOR_CONFIG,
  ...DEFAULT_ANNOTATOR_CONFIG,
  ...DEFAULT_SCREEN_CONFIG,
} as ViewSettings;

const COLUMN = 300;
const PAGE = 400;

// pandoc puts a display equation inside the paragraph that introduces it.
const paragraph = (math: string) => `<p>as everyone knows: ${math} where the terms</p>`;
const terms = (n: number) =>
  Array.from({ length: n }, (_, i) => `<mo>+</mo><msup><mi>a</mi><mn>${i}</mn></msup>`).join('');
const WIDE = paragraph(`<math display="block"><mrow><mi>b</mi>${terms(30)}</mrow></math>`);
const NARROW = paragraph(`<math display="block"><mrow><mi>b</mi>${terms(2)}</mrow></math>`);
const MEDIUM = paragraph(`<math display="block"><mrow><mi>b</mi>${terms(6)}</mrow></math>`);
// Past a math font's glyphs, its line overflows the <math> by more the larger the text.
const large = (n: number) =>
  paragraph(
    `<math display="block" style="font-size: 48px"><mrow><mi>b</mi>${terms(n)}</mrow></math>`,
  );
const NARROW_COLUMN = 120;
const rows = Array.from(
  { length: 40 },
  (_, i) => `<mtr><mtd><mi>x</mi><mo>=</mo><mn>${i}</mn></mtd></mtr>`,
).join('');
const TALL = paragraph(`<math display="block"><mtable>${rows}</mtable></math>`);
const TALL_IN_BOX = paragraph(
  `<math display="block" style="height: 100px"><mtable>${rows}</mtable></math>`,
);

let iframe: HTMLIFrameElement | null = null;

const nextFrame = (win: Window) => new Promise((r) => win.requestAnimationFrame(r));

const loadSection = async (body: string, paginated = false) => {
  iframe = document.createElement('iframe');
  iframe.style.cssText = `width: ${COLUMN}px; height: ${PAGE}px; border: 0`;
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(
    `<!doctype html><html><head><style>${getStyles(viewSettings)}</style></head>` +
      `<body class="${paginated ? 'paginated-mode' : ''}">${body}</body></html>`,
  );
  doc.close();
  // foliate's paginator sets these on the section's root
  doc.documentElement.style.setProperty('--available-width', `${COLUMN}`);
  doc.documentElement.style.setProperty('--available-height', `${PAGE}`);
  applyScrollableStyle(doc);
  // the fit decision waits for layout (a one-shot ResizeObserver)
  await nextFrame(doc.defaultView!);
  await nextFrame(doc.defaultView!);
  const wrapper = doc.querySelector<HTMLElement>(`.${SCROLL_WRAPPER_CLASS}`)!;
  const math = wrapper.querySelector('math')!;
  return { wrapper, math };
};

const relayout = async (width: number) => {
  const doc = iframe!.contentDocument!;
  iframe!.style.width = `${width}px`;
  doc.documentElement.style.setProperty('--available-width', `${width}`);
  await nextFrame(doc.defaultView!);
  await nextFrame(doc.defaultView!);
};

afterEach(() => {
  iframe?.remove();
  iframe = null;
});

describe('a swipe over a display equation that overflows scrolls it instead of turning the page', () => {
  it('scrolls an equation wider than the column sideways', async () => {
    const { math } = await loadSection(WIDE);

    const box = findScrollableBox(math.querySelector('msup'));
    expect(box, 'swipe over the equation finds a scroll box').not.toBeNull();
    expect(shouldTableScrollConsumeTouch(box!, -40, 2), 'sideways swipe scrolls it').toBe(true);
    box!.scrollLeft = 10_000;
    const last = [...math.querySelectorAll('msup')].pop()!.getBoundingClientRect();
    expect(last.right, 'last term scrolls into view').toBeLessThanOrEqual(
      box!.getBoundingClientRect().right + 1,
    );
  });

  it('scrolls an equation taller than the page within one page', async () => {
    const { math } = await loadSection(TALL, true);

    const box = findScrollableBox(math.querySelector('mtd'));
    expect(box, 'swipe over the equation finds a scroll box').not.toBeNull();
    expect(box!.getBoundingClientRect().height).toBeLessThanOrEqual(PAGE);
    expect(shouldTableScrollConsumeTouch(box!, 2, -40), 'vertical swipe scrolls it').toBe(true);
    box!.scrollTop = 10_000;
    const last = [...math.querySelectorAll('mtd')].pop()!.getBoundingClientRect();
    expect(last.bottom, 'last row scrolls into view').toBeLessThanOrEqual(
      box!.getBoundingClientRect().bottom + 1,
    );
  });

  it('scrolls an equation taller than the height the book gives it', async () => {
    const { math } = await loadSection(TALL_IN_BOX, true);

    const box = findScrollableBox(math.querySelector('mtd'));
    expect(box, 'swipe over the equation finds a scroll box').not.toBeNull();
    expect(shouldTableScrollConsumeTouch(box!, 2, -40), 'vertical swipe scrolls it').toBe(true);
  });

  it('scrolls an equation that fit at load but overflows after a relayout', async () => {
    // rotating the device or raising the font size relayouts without a reload
    const { math } = await loadSection(MEDIUM);
    expect(findScrollableBox(math.querySelector('msup')), 'fits at load').toBeNull();

    await relayout(NARROW_COLUMN);
    const box = findScrollableBox(math.querySelector('msup'));
    expect(box, 'swipe over the equation finds a scroll box').not.toBeNull();
    box!.scrollLeft = 10_000;
    const last = [...math.querySelectorAll('msup')].pop()!.getBoundingClientRect();
    expect(last.right, 'last term scrolls into view').toBeLessThanOrEqual(
      box!.getBoundingClientRect().right + 1,
    );
  });

  it('leaves an equation that fits to the page turn', async () => {
    const { wrapper, math } = await loadSection(NARROW, true);

    expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS)).toBe(true);
    expect(findScrollableBox(math.querySelector('msup'))).toBeNull();
    expect(math.getBoundingClientRect().width).toBe(COLUMN);
  });

  it('leaves an equation in large text that fits to the page turn', async () => {
    const { math } = await loadSection(large(2), true);

    expect(math.scrollHeight - math.clientHeight, 'the font overflows the box').toBeGreaterThan(4);
    expect(findScrollableBox(math.querySelector('msup'))).toBeNull();
  });

  it('scrolls a wide equation in large text sideways only', async () => {
    const { math } = await loadSection(large(30), true);

    expect(math.scrollHeight - math.clientHeight, 'the font overflows the box').toBeGreaterThan(4);
    const box = findScrollableBox(math.querySelector('msup'))!;
    expect(shouldTableScrollConsumeTouch(box, -40, 2), 'sideways swipe').toBe(true);
    expect(shouldTableScrollConsumeTouch(box, 2, -40), 'vertical swipe').toBe(false);
    expect(shouldTableScrollConsumeWheel(box, 0, 40), 'vertical wheel').toBe(false);
  });
});
