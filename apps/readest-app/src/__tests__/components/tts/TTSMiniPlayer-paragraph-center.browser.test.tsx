/**
 * The TTS mini player in Paragraph Mode, measured with real layout.
 *
 * The card centers in its book cell, which a pinned sidebar pushes right. The
 * Paragraph Mode overlay covers the whole window, sidebar included, and its
 * paragraph and bar center on the window (#4474), so the card sat off to one
 * side of everything else on screen. It now centers on the window too, and
 * since the paragraph bar sits in the same bottom-center spot, the card rises
 * above the bar (and its display settings) while the bar shows, as it does
 * above the reader toolbar. Outside Paragraph Mode it keeps centering on the
 * book.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: false, hasSafeAreaInset: h.safeArea } }),
}));
const h = vi.hoisted(() => ({ paragraphMode: false, safeArea: false }));

// The reader store's fields these two components share, in a real zustand
// store so the bar's report reaches the card.
vi.mock('@/store/readerStore', async () => {
  const { create } = await import('zustand');
  const c = await import('@/services/constants');
  const settings = (enabled: boolean) => ({
    ...c.DEFAULT_VIEW_CONFIG,
    ...c.DEFAULT_BOOK_LAYOUT,
    ...c.DEFAULT_TTS_CONFIG,
    paragraphMode: { enabled },
  });
  const on = settings(true);
  const off = settings(false);
  const useReaderStore = create<{
    hoveredBookKey: string;
    bottomBarTab: string;
    paragraphBar: { bookKey: string; height: number } | null;
    setHoveredBookKey: (key: string) => void;
    setParagraphBar: (bar: { bookKey: string; height: number } | null) => void;
    getViewSettings: () => typeof on;
  }>()((set) => ({
    hoveredBookKey: '',
    bottomBarTab: '',
    paragraphBar: null,
    setHoveredBookKey: (key) => set({ hoveredBookKey: key }),
    setParagraphBar: (bar) => set({ paragraphBar: bar }),
    getViewSettings: () => (h.paragraphMode ? on : off),
  }));
  return { useReaderStore };
});
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: 'Chapter 1' }),
}));
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  return {
    ...bookDataStoreHooks(() => ({
      getBookData: () => ({ book: { title: 'Alice in Wonderland', coverImageUrl: null } }),
    })),
  };
});

import TTSMiniPlayer from '@/app/reader/components/tts/TTSMiniPlayer';
import ParagraphBar from '@/app/reader/components/paragraph/ParagraphBar';
import { useReaderStore } from '@/store/readerStore';
import { getTTSMiniPlayerBottomOffset } from '@/app/reader/utils/ttsMiniPlayerPosition';

const SIDEBAR = 240;
const MARGIN = 16;
const GAP = 8;
const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

// The book cell beside a pinned sidebar, as in the reader's grid.
const reader = (
  width: number,
  height: number,
  sidebar: number,
  withBar = false,
  insets = NO_INSETS,
) => (
  <div style={{ position: 'absolute', left: sidebar, top: 0, width: width - sidebar, height }}>
    {withBar && (
      <ParagraphBar
        bookKey='b1'
        currentIndex={1}
        totalParagraphs={31}
        onPrev={() => {}}
        onNext={() => {}}
        onClose={() => {}}
        ttsActive
        onToggleTtsAudio={() => {}}
        fontScaleIndex={2}
        onFontScaleIndexChange={() => {}}
        gridInsets={insets}
      />
    )}
    <TTSMiniPlayer
      bookKey='b1'
      isPlaying
      buffering={false}
      isEink={false}
      visible
      hasTimeline
      audioTransport={false}
      timeoutTimestamp={0}
      chapterRemainingSec={null}
      gridInsets={insets}
      onTogglePlay={() => {}}
      onBackward={() => {}}
      onForward={() => {}}
      onSeekRelative={() => {}}
      onStop={() => {}}
      onExpand={() => {}}
      onGetPlaybackInfo={() => ({ position: 10, duration: 100, measuredFraction: 0.4 })}
    />
  </div>
);
const renderReader = (...args: Parameters<typeof reader>) => render(reader(...args));

const card = () =>
  document.querySelector<HTMLElement>('[aria-label^="Reading aloud"]')!.getBoundingClientRect();
const center = (rect: DOMRect) => rect.left + rect.width / 2;
// The topmost edge of the paragraph bar: its card, or the settings panel above it.
const barTop = () => {
  const prev = document.querySelector('[aria-label="Previous Paragraph"]')!;
  const tops = [prev.parentElement!.getBoundingClientRect().top];
  const decrease = document.querySelector('[aria-label="Decrease font size"]');
  if (decrease) tops.push(decrease.parentElement!.getBoundingClientRect().top);
  return Math.min(...tops);
};

beforeAll(() => {
  // The card eases its `bottom`; read where it lands, not where it is mid-way.
  const style = document.createElement('style');
  style.textContent = '* { transition: none !important; }';
  document.head.appendChild(style);
});
beforeEach(() => {
  h.paragraphMode = false;
  h.safeArea = false;
  useReaderStore.setState({ hoveredBookKey: '', paragraphBar: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TTS mini player beside a pinned sidebar (1280x800)', () => {
  test('in Paragraph Mode it centers on the window', async () => {
    await page.viewport(1280, 800);
    h.paragraphMode = true;
    renderReader(1280, 800, SIDEBAR);
    expect(center(card())).toBeCloseTo(1280 / 2, 1);
  });

  test('outside Paragraph Mode it centers on the book cell, as before', async () => {
    await page.viewport(1280, 800);
    renderReader(1280, 800, SIDEBAR);
    expect(center(card())).toBeCloseTo(SIDEBAR + (1280 - SIDEBAR) / 2, 1);
  });

  test('it rises above the paragraph bar while the bar shows, and settles once it hides', async () => {
    await page.viewport(1280, 800);
    vi.useFakeTimers();
    h.paragraphMode = true;
    renderReader(1280, 800, SIDEBAR, true);

    // The bar shows when Paragraph Mode opens.
    expect(card().bottom).toBe(barTop() - GAP);

    // Its display settings open above it: the card clears those too.
    act(() => {
      fireEvent.click(document.querySelector('[aria-label="Settings"]')!);
    });
    expect(card().bottom).toBe(barTop() - GAP);
    act(() => {
      fireEvent.click(document.querySelector('[aria-label="Settings"]')!);
    });

    // The bar auto-hides; the card goes back to its resting place.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    const rest = getTTSMiniPlayerBottomOffset(useReaderStore.getState().getViewSettings('b1')!);
    expect(card().bottom).toBe(800 - rest);
  });
});

describe('TTS mini player over the paragraph bar with a bottom safe area', () => {
  test('it stays above the bar when the inset changes while the bar shows', async () => {
    await page.viewport(393, 852);
    h.paragraphMode = true;
    h.safeArea = true;
    const { rerender } = renderReader(393, 852, 0, true);
    expect(card().bottom).toBeCloseTo(barTop() - GAP, 0);
    // Let the observer's first callback (a frame after observe()) land, so
    // only a real resize can remeasure from here on.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    // A native inset update (rotation, a toolbar change) pads the bar higher.
    rerender(reader(393, 852, 0, true, { ...NO_INSETS, bottom: 34 }));
    await expect.poll(() => card().bottom - (barTop() - GAP)).toBeCloseTo(0, 0);
  });
});

describe('TTS mini player on a phone (393x852)', () => {
  test('in Paragraph Mode it keeps the inset-x-4 margins', async () => {
    await page.viewport(393, 852);
    h.paragraphMode = true;
    renderReader(393, 852, 0);
    expect(card().left).toBe(MARGIN);
    expect(card().right).toBe(393 - MARGIN);
  });
});
