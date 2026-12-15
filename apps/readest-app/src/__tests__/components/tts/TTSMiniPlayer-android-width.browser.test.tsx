/**
 * The minimal TTS mini player's single row on narrow phones, measured with real
 * layout.
 *
 * Android's system font scale grows text only: rem and px are untouched, so the
 * card keeps its width while the time label renders wider. A fixed `w-14` time
 * box cut the countdown to "-3…" on a 360dp phone as soon as the system font
 * size went up (#8118). The box is now the 56px floor sized to its label, the
 * transport buttons give up their side padding first when the row runs out of
 * room, and the end boxes give way only after that. The time follows the system
 * font size up to 1.5x; the speed badge on the settings glyph doesn't follow it.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

const scale = vi.hoisted(() => ({ value: 1.25 }));
// The WebView's text zoom as the app reads it; atFontScale applies the same
// factor to the rendered text.
const zoom = vi.hoisted(() => ({ value: 1 }));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/style')>()),
  getTextZoom: () => zoom.value,
}));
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

const PHONE_360 = 359; // the reporter's 360dp class screen
const PHONE_375 = 375;
const PHONE_320 = 320; // iPhone mini with Display Zoom
const DESKTOP = 1024;

/**
 * Android's text zoom: every text run renders at its declared font size times
 * factor, px and rem lengths untouched.
 */
const atFontScale = (root: HTMLElement, factor: number) => {
  const texts = Array.from(root.querySelectorAll<HTMLElement>('*')).filter((el) =>
    Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()),
  );
  const sizes = texts.map((el) => parseFloat(getComputedStyle(el).fontSize));
  texts.forEach((el, i) => {
    el.style.fontSize = `${sizes[i]! * factor}px`;
  });
};

const renderMinimal = async (
  viewportWidth: number,
  {
    factor = 1,
    timerMinutes = 0,
    remaining = 12120,
    highlight = false,
    blank = false,
  }: {
    factor?: number;
    timerMinutes?: number;
    remaining?: number;
    /** Highlight in the settings glyph's slot (#8498). */
    highlight?: boolean;
    /** No playback info yet: the time box has no time to show. */
    blank?: boolean;
  } = {},
) => {
  await page.viewport(viewportWidth, 780);
  zoom.value = factor;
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
        timeoutTimestamp={timerMinutes ? Date.now() + timerMinutes * 60_000 : 0}
        chapterRemainingSec={null}
        gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        onTogglePlay={() => {}}
        onBackward={() => {}}
        onForward={() => {}}
        onSeekRelative={() => {}}
        onStop={() => {}}
        onExpand={() => {}}
        onHighlight={highlight ? () => {} : undefined}
        onGetPlaybackInfo={() =>
          blank ? null : { position: 0, duration: remaining, measuredFraction: 0 }
        }
      />
    </div>,
  );
  await document.fonts.ready;
  const play = screen.getByLabelText('Pause');
  const card = play.closest('.rounded-2xl') as HTMLElement;
  atFontScale(card, factor);
  const row = play.parentElement as HTMLElement;
  const time = screen.getByLabelText('Open Read Aloud player');
  const rect = (el: Element) => el.getBoundingClientRect();
  return {
    card,
    row,
    play,
    time,
    leftEnd: row.firstElementChild as HTMLElement,
    get settings() {
      return screen.getByLabelText('Playback settings');
    },
    transport: Array.from(row.querySelectorAll('button')).slice(1),
    label: time.querySelector('span') as HTMLElement,
    get badge() {
      return screen.getByText('1.1×');
    },
    /** The right edge of the row's content box: past it is the card's padding. */
    rowContentRight: rect(row).right - parseFloat(getComputedStyle(row).paddingRight),
    /** Play glyph's offset from the card's midpoint. */
    playOffset: () => {
      const p = rect(play);
      const c = rect(card);
      return p.left + p.width / 2 - (c.left + c.width / 2);
    },
  };
};

const width = (el: Element) => el.getBoundingClientRect().width;

/**
 * Whether the label shows all of its text. scrollWidth rounds to whole pixels,
 * but an ellipsis replaces the last glyph on any overflow, so compare against
 * the label's own max-content width, measured off the row.
 */
const isComplete = (label: HTMLElement) => {
  const probe = label.cloneNode(true) as HTMLElement;
  Object.assign(probe.style, { position: 'absolute', maxWidth: 'none', width: 'max-content' });
  document.body.appendChild(probe);
  const natural = width(probe);
  probe.remove();
  return width(label) >= natural - 0.01;
};

beforeEach(() => {
  scale.value = 1.25;
});

afterEach(() => {
  cleanup();
});

describe('minimal mini player on narrow phones', () => {
  test('a 360dp phone: the transport gives up padding, the end boxes keep 56px', async () => {
    const { settings, time, transport, label, playOffset } = await renderMinimal(PHONE_360);
    expect(width(settings)).toBeCloseTo(56, 0);
    expect(width(time)).toBeCloseTo(56, 0);
    expect(Math.abs(playOffset())).toBeLessThan(0.5);
    // Only as much padding as the row needs, never below the 32px hit target.
    for (const button of transport) {
      expect(width(button)).toBeCloseTo(width(transport[0]!), 1);
      expect(width(button)).toBeLessThan(40.5);
      expect(width(button)).toBeGreaterThanOrEqual(32.5);
    }
    expect(isComplete(label), 'the label shows all of its text').toBe(true);
  });

  // The widest label below 100 hours still fits the floor at the default font,
  // so "-10:00" -> "-9:59" moves no glyph.
  test('a six-column label stays inside the 56px floor', async () => {
    const { time, label, playOffset } = await renderMinimal(PHONE_360, { remaining: 36000 });
    expect(label.textContent).toBe('-10:00');
    expect(isComplete(label), 'the label shows all of its text').toBe(true);
    expect(width(time)).toBeCloseTo(56, 0);
    expect(Math.abs(playOffset())).toBeLessThan(0.5);
  });

  test('a row that fits keeps the full p-1 transport', async () => {
    const { settings, time, transport, playOffset } = await renderMinimal(PHONE_375);
    for (const button of transport) expect(width(button)).toBeCloseTo(40.5, 1);
    expect(width(settings)).toBeCloseTo(56, 0);
    expect(width(time)).toBeCloseTo(56, 0);
    expect(Math.abs(playOffset())).toBeLessThan(0.5);
  });

  // 1.35x is what the reported screenshot measured; 2x is Android's largest
  // system font size.
  test.each([1, 1.35, 2])('the countdown is complete at a %sx font scale', async (factor) => {
    const { time, label, rowContentRight } = await renderMinimal(PHONE_360, { factor });
    expect(label.textContent).toBe('-3:22');
    expect(isComplete(label), 'the label shows all of its text').toBe(true);
    expect(width(time)).toBeGreaterThanOrEqual(55.9);
    expect(time.getBoundingClientRect().right).toBeLessThanOrEqual(rowContentRight + 0.5);
  });

  test('a 320px card fits the row inside its padding at the default font', async () => {
    const { time, label, rowContentRight } = await renderMinimal(PHONE_320);
    expect(isComplete(label), 'the label shows all of its text').toBe(true);
    expect(time.getBoundingClientRect().right).toBeLessThanOrEqual(rowContentRight + 0.5);
  });

  // No room left anywhere: the label truncates inside the row rather than
  // running past the card's edge, where overflow-hidden would cut it mid-glyph.
  test('a 320px card at 2x truncates the label instead of clipping it', async () => {
    const { card, label, rowContentRight } = await renderMinimal(PHONE_320, { factor: 2 });
    expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(rowContentRight + 0.5);
    expect(label.getBoundingClientRect().right).toBeLessThan(card.getBoundingClientRect().right);
  });

  // "149:59" is wider than the 56px floor at the default font; only the time
  // label may size the box, so the glyphs stay put while a timer counts down.
  test('a long sleep timer does not widen the time box', async () => {
    const { time, playOffset } = await renderMinimal(PHONE_375, { timerMinutes: 150 });
    const timer = screen.getByText(/^14\d:\d\d$/);
    expect(width(timer.querySelector('svg')!), 'the alarm icon keeps its size').toBeCloseTo(
      17.5,
      1,
    );
    expect(width(time)).toBeCloseTo(56, 0);
    expect(Math.abs(playOffset())).toBeLessThan(0.5);
  });

  // The row can't make room for the time much past 1.5x, and the full player
  // shows it at any size, so the time stops growing there.
  test.each([
    [1.35, 14 * 1.35],
    [2, 14 * 1.5],
  ])('at %sx the time renders at %spx', async (factor, px) => {
    const { label } = await renderMinimal(PHONE_360, { factor });
    expect(parseFloat(getComputedStyle(label).fontSize)).toBeCloseTo(px, 1);
    expect(isComplete(label), 'the label shows all of its text').toBe(true);
  });

  // The badge is part of the px-sized settings glyph: it keeps the glyph's
  // scale instead of growing into the first skip glyph.
  test('the speed badge keeps its size at 2x', async () => {
    const at1x = width((await renderMinimal(PHONE_360)).badge);
    cleanup();
    const { badge, transport } = await renderMinimal(PHONE_360, { factor: 2 });
    // Scaled text doesn't hit the 1x metrics to the pixel; growing would double it.
    expect(Math.abs(width(badge) / at1x - 1), 'badge width vs 1x').toBeLessThan(0.1);
    expect(badge.getBoundingClientRect().right).toBeLessThanOrEqual(
      transport[0]!.getBoundingClientRect().left + 0.5,
    );
  });

  test('the time over an armed sleep timer stays inside the row at 2x', async () => {
    const { row, time, label } = await renderMinimal(PHONE_360, { factor: 2, timerMinutes: 45 });
    const timer = screen.getByText(/^4\d:\d\d$/);
    const r = row.getBoundingClientRect();
    expect(time.scrollHeight).toBeLessThanOrEqual(time.clientHeight + 0.5);
    expect(label.getBoundingClientRect().top).toBeGreaterThanOrEqual(r.top - 0.5);
    expect(timer.getBoundingClientRect().bottom).toBeLessThanOrEqual(r.bottom + 0.5);
  });

  // #8498: Highlight takes the settings glyph's box, so nothing else moves.
  test('Highlight in the settings slot keeps the 56px end boxes and the centered play glyph', async () => {
    const { leftEnd, time, playOffset } = await renderMinimal(PHONE_360, { highlight: true });
    expect(leftEnd.getAttribute('aria-label')).toBe('Highlight');
    expect(width(leftEnd)).toBeCloseTo(56, 0);
    expect(width(time)).toBeCloseTo(56, 0);
    expect(Math.abs(playOffset())).toBeLessThan(0.5);
  });

  test('the chevron in a blank time box stays inside the 56px box and the row at 2x', async () => {
    const { row, time, playOffset } = await renderMinimal(PHONE_360, {
      highlight: true,
      blank: true,
      factor: 2,
      timerMinutes: 45,
    });
    const chevron = time.querySelector('svg')!;
    const timer = screen.getByText(/^4\d:\d\d$/);
    const r = row.getBoundingClientRect();
    expect(width(time)).toBeCloseTo(56, 0);
    expect(Math.abs(playOffset())).toBeLessThan(0.5);
    expect(time.scrollHeight).toBeLessThanOrEqual(time.clientHeight + 0.5);
    expect(chevron.getBoundingClientRect().top).toBeGreaterThanOrEqual(r.top - 0.5);
    expect(timer.getBoundingClientRect().bottom).toBeLessThanOrEqual(r.bottom + 0.5);
  });

  test('a wide card keeps the p-1 transport and text-sm', async () => {
    scale.value = 1;
    const { card, transport, label } = await renderMinimal(DESKTOP);
    expect(card.clientWidth).toBeCloseTo(448, 0); // sm:max-w-md
    for (const button of transport) expect(width(button)).toBeCloseTo(34, 1);
    expect(parseFloat(getComputedStyle(label).fontSize)).toBeCloseTo(14, 0);
    expect(isComplete(label), 'the label shows all of its text').toBe(true);
  });
});
