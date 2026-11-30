/**
 * The minimal TTS mini player's single row on a 360dp Android phone, measured
 * with real layout.
 *
 * Android's system font scale grows glyphs only: rem and px are untouched, so
 * the card keeps its 327px width while the time label renders taller and wider.
 * A hard `w-14` on the time box therefore clipped the countdown to "-3…" as
 * soon as the system font size went up (#8118). The box is now max-content with
 * a 3.5rem floor, and below a 360px card the transport's horizontal padding
 * collapses so the row can pay for the wider label (#7916 makes the same move
 * in the player sheet). Wider cards keep the old spacing.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

const scale = vi.hoisted(() => ({ value: 1.25 }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
// The phone path of the real hook: 26px glyphs render at 32.5px below 480px.
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size * scale.value,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: { isMobile: true, hasSafeAreaInset: true, isAndroidApp: true },
  }),
}));
vi.mock('@/store/readerStore', () => {
  const state = {
    hoveredBookKey: '',
    bottomBarTab: '',
    setHoveredBookKey: () => {},
    getViewSettings: () => ({ ttsPlayerStyle: 'minimal', ttsRate: 1.1 }),
  };
  return { useReaderStore: () => state };
});
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: '' }),
}));
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  return {
    ...bookDataStoreHooks(() => ({
      getBookData: () => ({ book: { title: 'A Book', coverImageUrl: null } }),
    })),
  };
});

import TTSMiniPlayer from '@/app/reader/components/tts/TTSMiniPlayer';

const PHONE = 359; // 360dp class screen, minus the scrollbar-less viewport edge
const DESKTOP = 1024;
const MARGIN = 16;

const renderMinimal = (viewportWidth: number) => {
  render(
    <div style={{ position: 'fixed', left: 0, top: 0, width: viewportWidth, height: 780 }}>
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
        gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        onTogglePlay={() => {}}
        onBackward={() => {}}
        onForward={() => {}}
        onStop={() => {}}
        onExpand={() => {}}
        onGetPlaybackInfo={() => ({ position: 9000, duration: 21120, measuredFraction: 0.2 })}
      />
    </div>,
  );
  const play = screen.getByLabelText('Pause');
  const time = screen.getByLabelText('Open Read Aloud player');
  return {
    row: play.parentElement as HTMLElement,
    card: play.closest('.rounded-2xl') as HTMLElement,
    settings: screen.getByLabelText('Playback settings'),
    transport: screen.getByLabelText('Previous Sentence'),
    time,
    label: time.querySelector('span') as HTMLElement,
  };
};

/** Android's text zoom in one line: it multiplies the rendered font size. */
const atFontScale = (el: HTMLElement, factor: number) => {
  const base = parseFloat(getComputedStyle(el).fontSize);
  el.style.fontSize = `${base * factor}px`;
};

beforeEach(() => {
  scale.value = 1.25;
});

afterEach(() => {
  cleanup();
});

describe('minimal mini player on a 360dp Android phone', () => {
  test('the transport row fits its card instead of overrunning it', async () => {
    await page.viewport(PHONE, 780);
    const { row, card } = renderMinimal(PHONE);
    expect(card.clientWidth).toBeCloseTo(PHONE - MARGIN * 2, 0);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
    // The narrow-card gate is what makes the wider label affordable.
    const transport = screen.getByLabelText('Previous Sentence');
    expect(parseFloat(getComputedStyle(transport).paddingLeft)).toBeCloseTo(0, 0);
  });

  test('both end boxes keep at least the 56px they mirror', async () => {
    await page.viewport(PHONE, 780);
    const { settings, time } = renderMinimal(PHONE);
    expect(settings.getBoundingClientRect().width).toBeCloseTo(56, 0);
    expect(time.getBoundingClientRect().width).toBeGreaterThanOrEqual(55.9);
  });

  // 1.35x is what the reported screenshot measured; 2x is Android's largest
  // system font size, which the player sheet already survives.
  test.each([1, 1.35, 2])('the countdown is complete at a %sx font scale', async (factor) => {
    await page.viewport(PHONE, 780);
    const { row, time, label } = renderMinimal(PHONE);
    atFontScale(label, factor);
    expect(label.textContent).toBe('-3:22');
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
    const box = time.getBoundingClientRect().width;
    expect(box).toBeGreaterThanOrEqual(55.9);
    // Measured on this harness: the label needs 34px at 1x, 46px at 1.35x and
    // 68px at 2x, so the floor holds until ~1.4x and the box grows to 68.1px
    // for the largest Android system font size while the row keeps 16px spare.
    if (factor < 1.5) expect(box).toBeCloseTo(56, 0);
    else expect(box).toBeGreaterThan(60);
  });

  test('the row still ends inside the card at the largest font size', async () => {
    await page.viewport(PHONE, 780);
    const { card, settings, time, label } = renderMinimal(PHONE);
    atFontScale(label, 2);
    const timeRight = time.getBoundingClientRect().right;
    const cardRight = card.getBoundingClientRect().right;
    expect(timeRight).toBeLessThanOrEqual(cardRight + 0.5);
    // The label is wider than 56px here, so the box has to have grown past its
    // floor -- that growth, not a smaller font, is what keeps it readable.
    expect(time.getBoundingClientRect().width).toBeGreaterThan(60);
    // ...and it did not pay for that by shrinking the settings glyph's box.
    expect(settings.getBoundingClientRect().width).toBeCloseTo(56, 0);
  });

  test('a wide card keeps the untightened transport spacing and text-sm', async () => {
    await page.viewport(DESKTOP, 900);
    scale.value = 1;
    const { card, transport, label } = renderMinimal(DESKTOP);
    expect(card.clientWidth).toBeCloseTo(448, 0); // sm:max-w-md
    // p-1 is 4px; the @max-[360px] collapse must not reach a 448px card. Read a
    // transport button: the settings box carries p-1 unconditionally, so it
    // would keep 4px even if the gate leaked past a wide card.
    expect(parseFloat(getComputedStyle(transport).paddingLeft)).toBeCloseTo(4, 0);
    expect(parseFloat(getComputedStyle(transport).paddingRight)).toBeCloseTo(4, 0);
    expect(parseFloat(getComputedStyle(label).fontSize)).toBeCloseTo(14, 0);
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
  });
});
