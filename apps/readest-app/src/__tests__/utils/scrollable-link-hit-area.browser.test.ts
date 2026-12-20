import { describe, it, expect, afterEach, vi } from 'vitest';
import type { ViewSettings } from '@/types/book';
import { getStyles, applyLinkHitArea } from '@/utils/style';
import {
  applyScrollableStyle,
  findScrollableBox,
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

// #6857's sample: a full-width table whose last cell is a right-aligned link
// with no right padding, so the link ends flush with the table's edge.
const BOOK_CSS = `
  table { width: 100%; }
  td { padding: 5px; }
  td:last-child { padding-right: 0; }
  .right { text-align: right; }
`;
const BODY = `
  <table><tbody><tr>
    <td>Glowlight Tetra</td>
    <td class="right"><a href="https://duckduckgo.com/?q=Hemigrammus+erythrozonus">duckduckgo.com</a></td>
  </tr></tbody></table>
`;
// The same table with the link in the first cell and something else in the last
// cell sticking out 8px: that overflow isn't the link's and must stay scrollable.
const BODY_OTHER_OVERFLOW = `
  <table><tbody><tr>
    <td><a href="https://duckduckgo.com/">Glowlight Tetra</a></td>
    <td class="right"><span style="position: relative; left: 8px">duckduckgo.com</span></td>
  </tr></tbody></table>
`;

const poll = async (fn: () => boolean, timeout = 2000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 30));
  }
  return fn();
};

// The fit mark is set in a ResizeObserver callback after the next layout. A
// busy machine can delay that frame past a couple of seconds, so waiting for a
// fitting table gets a generous bound and must say which class was missing.
const FIT_WAIT_MS = 10_000;
// Leave room for the wait's own error to surface before Vitest gives up.
const FIT_TEST_TIMEOUT_MS = 20_000;

const waitForFit = async (wrapper: HTMLElement, timeoutMs = FIT_WAIT_MS) => {
  const marked = await poll(() => wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), timeoutMs);
  if (!marked) {
    throw new Error(
      `Table wrapper was not marked ${SCROLL_WRAPPER_FIT_CLASS} within ${timeoutMs}ms ` +
        '(expected the fit decision to run after layout)',
    );
  }
};

let iframe: HTMLIFrameElement | null = null;

// expectFit: wait for the fit decision and fail clearly when it never comes.
// Pass false for the tests whose subject is a wrapper that must stay scrollable.
const loadSection = async (
  extraCss = '',
  { body = BODY, hitArea = true, dir = 'ltr', expectFit = true } = {},
) => {
  iframe = document.createElement('iframe');
  iframe.style.cssText = 'width: 500px; height: 600px; border: 0';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(
    `<!doctype html><html dir="${dir}"><head><style>${BOOK_CSS}${extraCss}</style>` +
      `<style>${getStyles(viewSettings)}</style></head><body>${body}</body></html>`,
  );
  doc.close();
  if (hitArea) applyLinkHitArea(doc);
  applyScrollableStyle(doc);
  const wrapper = doc.querySelector<HTMLElement>(`.${SCROLL_WRAPPER_CLASS}`)!;
  if (expectFit) {
    await waitForFit(wrapper);
  } else {
    // Let a wrongly applied fit mark surface in the assertions below.
    await poll(() => wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS));
  }
  return { doc, wrapper };
};

afterEach(() => {
  iframe?.remove();
  iframe = null;
});

describe('table fit with enlarged link hit areas (#6857)', () => {
  it(
    'does not make a table that fits its column scroll because of a link at its edge',
    async () => {
      const { doc, wrapper } = await loadSection();
      const table = wrapper.querySelector('table')!;
      expect(table.getBoundingClientRect().width).toBeLessThanOrEqual(wrapper.clientWidth);
      expect(doc.documentElement.classList.contains('link-hit-area')).toBe(true);

      expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), 'table marked fit').toBe(true);
      expect(doc.defaultView!.getComputedStyle(wrapper).overflowX).toBe('visible');
    },
    FIT_TEST_TIMEOUT_MS,
  );

  it(
    'does the same for a link at the left edge of a right-to-left table',
    async () => {
      const { wrapper } = await loadSection(
        'td:last-child { padding-left: 0; } .right { text-align: left; }',
        { dir: 'rtl' },
      );
      expect(wrapper.scrollWidth - wrapper.clientWidth).toBeGreaterThan(4);

      expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), 'table marked fit').toBe(true);
    },
    FIT_TEST_TIMEOUT_MS,
  );

  it('still scrolls a table a few pixels wider than its column', async () => {
    const { wrapper } = await loadSection('table { min-width: calc(100% + 8px); }', {
      expectFit: false,
    });
    expect(wrapper.querySelector('table')!.offsetWidth).toBeGreaterThan(wrapper.clientWidth + 4);

    expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), 'table marked fit').toBe(false);
  });

  it('keeps overflow that is not a link hit area scrollable', async () => {
    const { wrapper } = await loadSection('', { body: BODY_OTHER_OVERFLOW, expectFit: false });
    expect(wrapper.scrollWidth - wrapper.clientWidth).toBeGreaterThan(4);

    expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), 'table marked fit').toBe(false);
  });

  it('gives no hit-area allowance in a document without enlarged hit areas', async () => {
    const { wrapper } = await loadSection('a { position: relative; left: 8px; }', {
      hitArea: false,
      expectFit: false,
    });
    expect(wrapper.scrollWidth - wrapper.clientWidth).toBeGreaterThan(4);

    expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), 'table marked fit').toBe(false);
  });

  it(
    'leaves a wheel or swipe over the fitting table to the page',
    async () => {
      const { doc, wrapper } = await loadSection();
      expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS), 'table marked fit').toBe(true);
      expect(findScrollableBox(doc.querySelector('a'))).toBeNull();
    },
    FIT_TEST_TIMEOUT_MS,
  );
});

describe('waitForFit', () => {
  it('keeps waiting when the fit mark arrives later than the old 2s bound', async () => {
    vi.useFakeTimers();
    try {
      const wrapper = document.createElement('div');
      wrapper.classList.add(SCROLL_WRAPPER_CLASS);
      const waiting = waitForFit(wrapper);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(wrapper.classList.contains(SCROLL_WRAPPER_FIT_CLASS)).toBe(false);
      wrapper.classList.add(SCROLL_WRAPPER_FIT_CLASS);
      await vi.advanceTimersByTimeAsync(30);
      await expect(waiting).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails with the missing fit class when it never arrives', async () => {
    vi.useFakeTimers();
    try {
      const wrapper = document.createElement('div');
      const rejected = expect(waitForFit(wrapper, 1_000)).rejects.toThrow(SCROLL_WRAPPER_FIT_CLASS);
      await vi.advanceTimersByTimeAsync(1_100);
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });
});
