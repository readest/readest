// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import StatusInfo, {
  getEinkBatteryLayout,
  getEinkLitLines,
} from '@/app/reader/components/StatusInfo';

vi.mock('../../../../app/reader/hooks/useCurrentTime', () => ({
  useCurrentTime: () => '09:32',
}));

let batteryLevel = 90;
vi.mock('../../../../app/reader/hooks/useCurrentBattery', () => ({
  useCurrentBatteryStatus: () => batteryLevel,
}));

const baseProps = {
  showTime: true,
  showBattery: true,
  showBatteryPercentage: true,
  fontSize: 14,
};

// The Hanvon Clear7: a 300 ppi panel reported at density 330.
const HANVON_DPR = 2.0625;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const renderPercentage = (isEink: boolean) => {
  const { container } = render(<StatusInfo {...baseProps} isEink={isEink} />);
  return container.querySelector('.battery-percentage') as HTMLElement;
};

describe('StatusInfo battery percentage legibility', () => {
  // The percentage sits on the battery fill, which is currentColor at 30%
  // opacity over the page: a mid tone in every theme, so themed base-content
  // text reads against it. An `invert` filter instead flipped the text to the
  // page's own tone -- near-white on a light theme, which vanished (#5045
  // dropped the explicit colors and left only the filter).
  it('uses themed text rather than an inverted filter in non-eink mode', () => {
    const percentage = renderPercentage(false);

    expect(percentage).not.toBeNull();
    expect(percentage.textContent).toBe('90');
    expect(percentage.classList.contains('invert')).toBe(false);
    expect(percentage.classList.contains('text-base-content')).toBe(true);
  });

  it('in eink mode sets the percentage beside the battery as plain text', () => {
    // A 1-bit panel cannot render a tinted fill for the number to sit on, and
    // an opaque one swallows it: the e-ink battery is an outline, and the
    // number is ordinary text next to it.
    batteryLevel = 35;
    const { container } = render(<StatusInfo {...baseProps} isEink />);
    const number = container.querySelector('.eink-battery + span') as HTMLElement;

    expect(container.querySelector('svg')).toBeNull();
    expect(container.querySelector('.battery-percentage')).toBeNull();
    expect(number.textContent).toBe('35');
    expect(number.classList.contains('text-base-content')).toBe(true);
  });

  it('in eink mode leaves the battery alone when the percentage is off', () => {
    batteryLevel = 35;
    const { container } = render(
      <StatusInfo {...baseProps} isEink showBatteryPercentage={false} />,
    );

    expect(container.querySelector('.eink-battery')).not.toBeNull();
    expect(container.querySelector('.eink-battery + span')).toBeNull();
  });
});

describe('StatusInfo battery percentage with a custom footer color (#6794)', () => {
  it('inherits the footer color instead of the theme text color', () => {
    batteryLevel = 90;
    const { container } = render(
      <div style={{ color: '#806000' }}>
        <StatusInfo {...baseProps} isEink={false} inheritTextColor />
      </div>,
    );
    const percentage = container.querySelector('.battery-percentage') as HTMLElement;

    expect(percentage.textContent).toBe('90');
    expect(percentage.classList.contains('text-base-content')).toBe(false);
    expect(percentage.style.color).toBe('');
  });

  it('does the same beside the e-ink battery', () => {
    batteryLevel = 90;
    const { container } = render(<StatusInfo {...baseProps} isEink inheritTextColor />);
    const number = container.querySelector('.eink-battery + span') as HTMLElement;

    expect(number.textContent).toBe('90');
    expect(number.classList.contains('text-base-content')).toBe(false);
    expect(number.style.color).toBe('');
  });
});

describe('StatusInfo e-ink battery', () => {
  it('is laid out in whole device pixels: the Hanvon at the default 14px', () => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(HANVON_DPR);
    batteryLevel = 100;
    const { container } = render(<StatusInfo {...baseProps} isEink />);
    const glyph = container.querySelector('.eink-battery') as HTMLElement;
    // 18 x 29 device px: the nub, two-pixel walls and four two-pixel lines.
    expect(parseFloat(glyph.style.width) * HANVON_DPR).toBeCloseTo(18, 3);
    expect(parseFloat(glyph.style.height) * HANVON_DPR).toBeCloseTo(29, 3);
    const pieces = [...glyph.querySelectorAll<HTMLElement>('i')];
    expect(pieces).toHaveLength(9);
    // Reading the style back goes through the CSSOM, which serialises with
    // six significant digits; layout receives the full doubles.
    expect(pieces.slice(5).map((p) => Math.round(parseFloat(p.style.top) * HANVON_DPR))).toEqual([
      22, 17, 12, 7,
    ]);
    // Untransformed: the raster path snaps plain boxes to the device grid, and
    // a fractional transform would defeat that snap (measured on the Hanvon).
    for (const piece of pieces) expect(piece.style.transform).toBe('');
  });

  it('re-snaps the glyph when the device pixel ratio changes', () => {
    const dpr = vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(2);
    const listeners: (() => void)[] = [];
    const query = {
      addEventListener: (_: string, listener: () => void) => listeners.push(listener),
      removeEventListener: (_: string, listener: () => void) => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      },
    };
    vi.stubGlobal('matchMedia', () => query);
    const { container } = render(<StatusInfo {...baseProps} isEink />);
    const glyph = container.querySelector('.eink-battery') as HTMLElement;
    expect(parseFloat(glyph.style.height) * 2).toBeCloseTo(29, 2);

    // A zoom or a moved window changes the ratio with no render of its own;
    // the subscription must re-snap the grid instead of leaving the lines
    // between device rows until some unrelated render.
    dpr.mockReturnValue(2.0625);
    act(() => {
      for (const listener of listeners) listener();
    });
    expect(parseFloat(glyph.style.height) * 2.0625).toBeCloseTo(29, 2);
  });

  it('stands the glyph above the number in vertical writing mode', () => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(HANVON_DPR);
    batteryLevel = 50;
    const { container } = render(<StatusInfo {...baseProps} isEink isVertical />);
    const glyph = container.querySelector('.eink-battery') as HTMLElement;
    const wrapper = glyph.parentElement as HTMLElement;
    // A column, not the LCD path's rotation: a transform would land the
    // glyph's boxes between device rows and smear the lines on a 1-bit panel.
    // The wrapper pins a horizontal writing mode, because this component sits
    // in .progressinfo's vertical-rl column where flex column would otherwise
    // resolve to the horizontal axis.
    expect(wrapper.className).toContain('flex-col');
    expect(wrapper.className).toContain('[writing-mode:horizontal-tb]');
    const number = wrapper.querySelector(':scope > span:last-child') as HTMLElement;
    expect(number.className).toContain('[writing-mode:horizontal-tb]');
    expect(number.textContent).toBe('50');
  });

  it.each([
    [100, 4],
    [99, 4],
    [80, 4],
    [79, 3],
    [60, 3],
    [59, 2],
    [50, 2],
    [40, 2],
    [39, 1],
    [21, 1],
    [20, 0],
    [12, 0],
  ])('lights %i%% of the battery with %i lines, in 20% strips of the capacity', (level, lit) => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(HANVON_DPR);
    batteryLevel = level;
    const { container } = render(<StatusInfo {...baseProps} isEink />);

    // The nub and the four walls come first; the lit lines follow.
    expect(container.querySelectorAll('.eink-battery i')).toHaveLength(5 + lit);
  });

  it.each([
    [20, 0],
    [21, 1],
    [49, 1],
    [50, 2],
    [79, 2],
    [80, 3],
  ])('keeps the 20%% / 80%% anchors when only three lines fit: %i%% lights %i', (level, lit) => {
    // 14px at DPR 1 fits three lines (getEinkBatteryLayout(14, 1)).
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(1);
    batteryLevel = level;
    const { container } = render(<StatusInfo {...baseProps} isEink />);

    expect(container.querySelectorAll('.eink-battery i')).toHaveLength(5 + lit);
  });

  it.each([
    [20, 0],
    [21, 1],
    [79, 1],
    [80, 2],
  ])('keeps the anchors with the two lines 14px fits at DPR 0.75: %i%% lights %i', (level, lit) => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(0.75);
    batteryLevel = level;
    const { container } = render(<StatusInfo {...baseProps} isEink />);

    expect(container.querySelectorAll('.eink-battery i')).toHaveLength(5 + lit);
  });

  it.each([
    [20, 0],
    [21, 1],
    [50, 1],
    [79, 1],
    [80, 1],
  ])('with the single line an 8px font fits at DPR 1, %i%% lights %i', (level, lit) => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(1);
    batteryLevel = level;
    const { container } = render(<StatusInfo {...baseProps} isEink fontSize={8} />);

    expect(container.querySelectorAll('.eink-battery i')).toHaveLength(5 + lit);
  });

  it('still shows the glyph at an extreme zoom-out, with and without the percentage', () => {
    // 8px at DPR 0.5 is 4 device px, below the smallest em: the layout
    // clamps to EINK_MIN_EM (5) instead of disappearing, so the battery
    // status stays visible even with the percentage off.
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(0.5);
    batteryLevel = 55;
    const withPercentage = render(<StatusInfo {...baseProps} isEink fontSize={8} />);
    expect(withPercentage.container.querySelector('.eink-battery')).not.toBeNull();
    expect(withPercentage.container.textContent).toContain('55');
    withPercentage.unmount();

    const glyphOnly = render(
      <StatusInfo {...baseProps} isEink fontSize={8} showBatteryPercentage={false} />,
    );
    expect(glyphOnly.container.querySelectorAll('.eink-battery i')).toHaveLength(6);
  });
});

describe('getEinkBatteryLayout', () => {
  it('fits four thick lines with even gaps into 1em on the Hanvon', () => {
    // 14px at 2.0625 is 28.875 device px; 2 + 2 + (3 + 2) * 4 + 3 + 2 = 29.
    expect(getEinkBatteryLayout(14, HANVON_DPR)).toEqual({
      width: 18,
      height: 29,
      nub: { x: 6, y: 0, width: 6, height: 2 },
      top: { x: 0, y: 2, width: 18, height: 2 },
      bottom: { x: 0, y: 27, width: 18, height: 2 },
      left: { x: 0, y: 4, width: 2, height: 23 },
      right: { x: 16, y: 4, width: 2, height: 23 },
      line: { x: 2, width: 14, height: 2 },
      lineYs: [22, 17, 12, 7],
    });
  });

  it('thins the lines before it drops any', () => {
    // 10px on the Hanvon is 20.625 device px. Two-pixel lines would leave
    // one-pixel gaps, so the lines thin to one pixel and all four still fit.
    expect(getEinkBatteryLayout(10, HANVON_DPR)).toMatchObject({
      width: 12,
      height: 20,
      line: { x: 2, width: 8, height: 1 },
      lineYs: [15, 12, 9, 6],
    });
  });

  it('drops lines as the em shrinks, then clamps to the smallest glyph', () => {
    expect(getEinkBatteryLayout(14, 1)).toMatchObject({
      line: { height: 1 },
      lineYs: [11, 8, 5],
    });
    expect(getEinkBatteryLayout(7, 1)).toMatchObject({ lineYs: [5] });
    // 6 device px: the 2 px gap no longer fits; a 1 px gap still yields one line.
    expect(getEinkBatteryLayout(6, 1)).toMatchObject({ lineYs: [4] });
    // 4 device px is below the smallest em: the layout clamps to 5 instead of
    // dropping the glyph.
    expect(getEinkBatteryLayout(4, 1)).toEqual(getEinkBatteryLayout(5, 1));
  });

  it('falls back to one-pixel gaps when nothing looser fits', () => {
    // 8px at DPR 0.75 is 6 device px (a browser zoom-out): the 2 px gap no
    // longer fits, so the last-resort tier still yields one line.
    expect(getEinkBatteryLayout(8, 0.75)).toMatchObject({
      width: 8,
      height: 8,
      top: { x: 0, y: 2, width: 8, height: 1 },
      line: { x: 1, width: 6, height: 2 },
      lineYs: [4],
    });
    // Below the smallest em the layout clamps to it rather than returning null.
    expect(getEinkBatteryLayout(8, 0.5)).toEqual(getEinkBatteryLayout(5, 1));
  });

  it('keeps every piece on the device grid with equal gaps of at least two pixels', () => {
    for (const dpr of [1, 1.25, 1.5, 2, HANVON_DPR, 2.75, 3.5]) {
      for (let fontSize = 7; fontSize <= 40; fontSize++) {
        const layout = getEinkBatteryLayout(fontSize, dpr)!;
        const em = fontSize * dpr;

        for (const rect of [layout.nub, layout.top, layout.bottom, layout.left, layout.right]) {
          for (const value of Object.values(rect)) expect(Number.isInteger(value)).toBe(true);
          expect(rect.x).toBeGreaterThanOrEqual(0);
          expect(rect.y).toBeGreaterThanOrEqual(0);
          expect(rect.x + rect.width).toBeLessThanOrEqual(layout.width);
          expect(rect.y + rect.height).toBeLessThanOrEqual(layout.height);
        }
        // The line carries no y of its own (its top comes from lineYs).
        for (const value of Object.values(layout.line)) expect(Number.isInteger(value)).toBe(true);
        expect(layout.line.x).toBeGreaterThanOrEqual(0);
        expect(layout.line.x + layout.line.width).toBeLessThanOrEqual(layout.width);
        expect(layout.line.x).toBe(layout.left.width);
        // Never more than 2 device px past the em, and a wider gap would not fit.
        expect(layout.height).toBeLessThanOrEqual(em + 2);
        expect(layout.height + layout.lineYs.length + 1).toBeGreaterThan(em + 2);

        const { line, lineYs, top, bottom } = layout;
        const gaps = [
          layout.height - bottom.height - lineYs[0]! - line.height,
          ...lineYs.slice(1).map((y, i) => lineYs[i]! - line.height - y),
          lineYs[lineYs.length - 1]! - (layout.nub.height + top.height),
        ];
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(2);
        expect(new Set(gaps).size).toBe(1);
      }
    }
  });
});

describe('getEinkLitLines', () => {
  it.each([
    // Four lines: one per 20% strip of the capacity (unchanged behaviour).
    [100, 4, 4],
    [80, 4, 4],
    [79, 4, 3],
    [60, 4, 3],
    [59, 4, 2],
    [40, 4, 2],
    [39, 4, 1],
    [21, 4, 1],
    [20, 4, 0],
    // Three lines keep the 20% / 80% anchors and split the middle.
    [79, 3, 2],
    [50, 3, 2],
    [49, 3, 1],
    [21, 3, 1],
    // Two lines and one line keep the anchors too.
    [79, 2, 1],
    [80, 2, 2],
    [79, 1, 1],
    [21, 1, 1],
    // No lines, nothing to light.
    [50, 0, 0],
  ])('lights %i%% of a %i-line glyph with %i lines', (level, count, lit) => {
    expect(getEinkLitLines(level, count)).toBe(lit);
  });

  it.each([1, 2, 3, 4])('anchors every %i-line glyph: empty at 20%%, full at 80%%', (count) => {
    expect(getEinkLitLines(20, count)).toBe(0);
    expect(getEinkLitLines(80, count)).toBe(count);
  });
});
