import { describe, it, expect, afterEach } from 'vitest';
import type { ViewSettings } from '@/types/book';
import { getStyles } from '@/utils/style';
import {
  applyScrollableStyle,
  findScrollableBox,
  shouldTableScrollConsumeTouch,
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
const rows = Array.from(
  { length: 40 },
  (_, i) => `<mtr><mtd><mi>x</mi><mo>=</mo><mn>${i}</mn></mtd></mtr>`,
).join('');
const TALL = paragraph(`<math display="block"><mtable>${rows}</mtable></math>`);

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

afterEach(() => {
  iframe?.remove();
  iframe = null;
});

describe('display equations wider or taller than the page scroll in their wrapper', () => {
  it('scrolls an equation wider than the column sideways instead of turning the page', async () => {
    const { wrapper, math } = await loadSection(WIDE);

    expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), 'wide equation marked fit').toBe(
      false,
    );
    expect(
      wrapper.scrollWidth - wrapper.clientWidth,
      'overflow reaches the wrapper',
    ).toBeGreaterThan(100);
    const term = math.querySelector('msup')!;
    expect(findScrollableBox(term), 'swipe over the equation finds its scroll box').toBe(wrapper);
    expect(shouldTableScrollConsumeTouch(wrapper, -40, 2), 'sideways swipe scrolls it').toBe(true);

    wrapper.scrollLeft = 10_000;
    const last = [...math.querySelectorAll('msup')].pop()!.getBoundingClientRect();
    expect(last.right, 'last term can be scrolled into view').toBeLessThanOrEqual(
      wrapper.getBoundingClientRect().right + 1,
    );
  });

  it('scrolls an equation taller than the page within one page', async () => {
    const { wrapper, math } = await loadSection(TALL, true);

    expect(math.scrollHeight).toBeGreaterThan(PAGE);
    expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), 'tall equation marked fit').toBe(
      false,
    );
    expect(wrapper.getBoundingClientRect().height).toBeLessThanOrEqual(PAGE);
    expect(findScrollableBox(math.querySelector('mtd')), 'swipe finds its scroll box').toBe(
      wrapper,
    );
    expect(shouldTableScrollConsumeTouch(wrapper, 2, -40), 'vertical swipe scrolls it').toBe(true);
  });

  it('leaves an equation that fits as it was', async () => {
    const { wrapper, math } = await loadSection(NARROW, true);

    expect(
      wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS),
      'fitting equation marked fit',
    ).toBe(true);
    expect(findScrollableBox(math.querySelector('msup'))).toBeNull();
    expect(math.getBoundingClientRect().width).toBe(COLUMN);
  });
});
