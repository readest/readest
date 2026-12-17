import { render, cleanup, act } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import RSVPOverlay from '@/app/reader/components/rsvp/RSVPOverlay';
import type { RSVPController, RsvpState } from '@/services/rsvp';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    themeCode: { primary: '#000', bg: '#fff', fg: '#111' },
    isDarkMode: false,
  }),
}));

await import('@/styles/globals.css');

const renderOverlay = () => {
  let state: RsvpState = {
    active: true,
    playing: true,
    words: Array.from({ length: 600 }, (_, i) => ({
      text: `word${i}`,
      orpIndex: 1,
      pauseMultiplier: 1,
    })),
    currentIndex: 0,
    currentPartIndex: 0,
    wpm: 300,
    punctuationPauseMs: 100,
    splitHyphens: false,
    cjkCharMode: false,
    startDelaySeconds: 3,
    hasCJK: false,
    progress: 0,
    chunkSize: 1,
    warmup: false,
    longWordDelay: false,
  };
  const listeners: EventListener[] = [];
  const controller = {
    get currentState() {
      return state;
    },
    get currentDisplayWord() {
      return state.words[state.currentIndex];
    },
    get currentChunkIndices() {
      return [state.currentIndex];
    },
    get currentCountdown() {
      return null;
    },
    getWpmOptions: vi.fn(() => [100, 200, 300]),
    getPunctuationPauseOptions: vi.fn(() => [25, 50, 100]),
    getStartDelayOptions: vi.fn(() => [0, 1, 2, 3]),
    getChunkSizeOptions: vi.fn(() => [1, 2, 3, 4, 5]),
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      if (type === 'rsvp-state-change') listeners.push(listener);
    }),
    removeEventListener: vi.fn(),
  };
  const result = render(
    <RSVPOverlay
      gridInsets={{ top: 0, bottom: 0, left: 0, right: 0 }}
      controller={controller as unknown as RSVPController}
      chapters={[]}
      currentChapterHref={null}
      onClose={vi.fn()}
      onChapterSelect={vi.fn()}
      onRequestNextPage={vi.fn()}
    />,
  );
  const goTo = (index: number) =>
    act(() => {
      state = { ...state, currentIndex: index };
      const event = new CustomEvent('rsvp-state-change', { detail: state });
      listeners.forEach((listener) => listener(event));
    });
  return { ...result, goTo };
};

// Which of the panel's visible lines word `index` is on, and how many lines show.
const lineOf = (container: HTMLElement, index: number) => {
  const panel = container.querySelector<HTMLElement>('[data-testid="rsvp-context-panel"]')!;
  const scroller = panel.parentElement!;
  const lineHeight = parseFloat(getComputedStyle(panel).lineHeight);
  const word = panel.querySelector(`[data-rsvp-word-index="${index}"]`)!.getBoundingClientRect();
  const center = word.top + word.height / 2 - scroller.getBoundingClientRect().top;
  return {
    line: Math.floor(center / lineHeight),
    lines: Math.round(scroller.clientHeight / lineHeight),
    scrollTop: scroller.scrollTop,
  };
};

describe('RSVPOverlay — context panel paging', () => {
  afterEach(async () => {
    cleanup();
    localStorage.clear();
    await page.viewport(1920, 1080);
  });

  // Re-renders and measures the panel at each of 330 words: about 5 s, but it
  // passed the default 15 s once on a heavily loaded machine.
  test.each([
    ['a phone', 412, 915],
    ['a desktop', 1920, 1080],
  ])(
    'on %s the word reads down from the second line and turns at the second-to-last',
    async (_, width, height) => {
      await page.viewport(width, height);
      const { container, goTo } = renderOverlay();
      let turns = 0;
      let previous = lineOf(container, 0);
      // Past word 250 the context window drops 50 words above every 50 words.
      for (let i = 1; i < 330; i++) {
        goTo(i);
        const now = lineOf(container, i);
        expect(now.lines).toBeGreaterThanOrEqual(4);
        // Never on the last two lines (reaching the second-to-last turns the
        // panel), and never on the first once the panel has scrolled.
        expect(now.line, `word ${i}`).toBeLessThan(now.lines - 2);
        if (now.scrollTop > 0) expect(now.line, `word ${i}`).toBeGreaterThanOrEqual(1);
        // Until the context window starts dropping words above (word 250), the
        // text keeps its line breaks, so a word moving up a line is a turn.
        if (i < 250 && now.line < previous.line) {
          turns++;
          expect(now.line, `word ${i} after a turn`).toBe(1);
        }
        previous = now;
      }
      expect(turns).toBeGreaterThanOrEqual(1);
    },
    45_000,
  );

  test('a jump back past the top brings the word to the second line', async () => {
    await page.viewport(412, 915);
    const { container, goTo } = renderOverlay();
    goTo(200);
    goTo(120);
    expect(lineOf(container, 120).line).toBe(1);
  });

  // A selection still being dragged (no mouseup or touchend yet) holds the
  // panel still, so the text under the finger doesn't move.
  test('a live selection in the panel holds the paging', async () => {
    await page.viewport(412, 915);
    const { container, goTo } = renderOverlay();
    const panel = container.querySelector<HTMLElement>('[data-testid="rsvp-context-panel"]')!;
    const range = document.createRange();
    range.selectNodeContents(panel.querySelector('[data-rsvp-word-index="3"]')!);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (let i = 1; i < 80; i++) goTo(i);
    expect(panel.parentElement!.scrollTop).toBe(0);
    document.getSelection()!.removeAllRanges();
  });

  // A short window (e.g. split screen in landscape) leaves the panel less
  // than two lines tall: the word's line goes to the top, inside the panel.
  test('keeps the word whole in a panel under two lines tall', async () => {
    await page.viewport(412, 240);
    const { container, goTo } = renderOverlay();
    const panel = container.querySelector<HTMLElement>('[data-testid="rsvp-context-panel"]')!;
    const scroller = panel.parentElement!;
    expect(scroller.clientHeight).toBeLessThan(2 * parseFloat(getComputedStyle(panel).lineHeight));
    for (let i = 1; i < 60; i++) {
      goTo(i);
      const word = panel.querySelector(`[data-rsvp-word-index="${i}"]`)!.getBoundingClientRect();
      const box = scroller.getBoundingClientRect();
      expect(word.top, `word ${i}`).toBeGreaterThanOrEqual(box.top);
      expect(word.bottom, `word ${i}`).toBeLessThanOrEqual(box.top + scroller.clientHeight);
    }
  });
});
