import { render, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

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

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
});

const state: RsvpState = {
  active: true,
  playing: false,
  words: [{ text: 'hello', orpIndex: 1, pauseMultiplier: 1 }],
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

const renderSettings = (hasCJK: boolean) => {
  const s = { ...state, hasCJK };
  const controller = {
    get currentState() {
      return s;
    },
    get currentDisplayWord() {
      return s.words[0];
    },
    get currentChunkIndices() {
      return [s.currentIndex];
    },
    get currentCountdown() {
      return null;
    },
    getWpmOptions: vi.fn(() => [100, 200, 300]),
    getPunctuationPauseOptions: vi.fn(() => [25, 50, 100]),
    getStartDelayOptions: vi.fn(() => [0, 1, 2, 3]),
    getChunkSizeOptions: vi.fn(() => [1, 2, 3, 4, 5]),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const view = render(
    <RSVPOverlay
      gridInsets={{ top: 0, bottom: 0, left: 0, right: 0 }}
      controller={controller as unknown as RSVPController}
      chapters={[]}
      currentChapterHref={null}
      onClose={vi.fn()}
      onChapterSelect={vi.fn()}
      onRequestNextPage={vi.fn()}
      onShowInPage={vi.fn()}
    />,
  );
  fireEvent.click(view.container.querySelector('[aria-label="Settings"]') as HTMLElement);
  return view;
};

// How opaque an element ends up on screen: the product of its own opacity
// and every ancestor's.
const shownOpacity = (el: Element) => {
  let opacity = 1;
  for (let node: Element | null = el; node; node = node.parentElement) {
    opacity *= Number(getComputedStyle(node).opacity);
  }
  return Math.round(opacity * 100) / 100;
};

const LABELS = [
  'Punctuation Delay',
  'Start Delay',
  'Resume Delay',
  'Font',
  'Split Hyphens',
  'Warm-up',
  'Long Word Delay',
  'In-Page',
  'Focus',
];
const CJK_LABELS = ['Character Mode', 'Highlight Word'];

const readRow = (hasCJK: boolean) => {
  const { container } = renderSettings(hasCJK);
  const spans = Array.from(container.querySelectorAll('span'));
  // CJK text is always one word per flash, and gets its own two toggles.
  const labels = hasCJK ? [...LABELS, ...CJK_LABELS] : [...LABELS, 'Words per Flash'];
  const opacity: Record<string, number> = {};
  for (const label of labels) {
    const span = spans.find((s) => s.textContent === label);
    expect(span, label).toBeDefined();
    opacity[label] = shownOpacity(span!);
  }
  for (const select of container.querySelectorAll('select')) {
    opacity[`select ${select.dataset['testid'] ?? select.value}`] = shownOpacity(select);
  }
  cleanup();
  return opacity;
};

describe('Speed Reading settings row', () => {
  test('every label and select is fully opaque in e-ink', () => {
    document.documentElement.setAttribute('data-eink', 'true');

    for (const hasCJK of [false, true]) {
      const opacity = readRow(hasCJK);
      const dimmed = Object.entries(opacity).filter(([, value]) => value !== 1);
      expect(dimmed, `hasCJK=${hasCJK}`).toEqual([]);
    }
  });

  test('outside e-ink the labels keep their dimming', () => {
    const opacity = readRow(false);

    expect(opacity['Start Delay']).toBe(0.4);
    expect(opacity['Split Hyphens']).toBe(0.5);
    expect(opacity['Focus']).toBe(0.5);
    expect(opacity['select rsvp-start-delay-select']).toBe(0.8);
  });
});
