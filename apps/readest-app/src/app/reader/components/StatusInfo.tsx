import React from 'react';
import clsx from 'clsx';
import { useCurrentTime } from '../hooks/useCurrentTime';
import { useCurrentBatteryStatus } from '../hooks/useCurrentBattery';
import { useDevicePixelRatio } from '../hooks/useDevicePixelRatio';

interface StatusInfoProps {
  showTime: boolean;
  showBattery: boolean;
  showBatteryPercentage: boolean;
  use24Hour?: boolean;
  isVertical?: boolean;
  isEink?: boolean;
  className?: string;
  /** A custom header/footer text color is set: the percentage inherits it. */
  inheritTextColor?: boolean;
  /** The header/footer font size in CSS px; the e-ink battery is sized from it. */
  fontSize: number;
  /** Backdrop for the scrolled-mode pill; see ProgressBar. */
  style?: React.CSSProperties;
}

interface DeviceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface EinkBatteryLayout {
  /** Whole box, in device pixels. */
  width: number;
  height: number;
  nub: DeviceRect;
  top: DeviceRect;
  bottom: DeviceRect;
  left: DeviceRect;
  right: DeviceRect;
  /** A level line's x, width and thickness; its y comes from `lineYs`. */
  line: Omit<DeviceRect, 'y'>;
  /** The top edge of every level line, bottom line first. */
  lineYs: number[];
}

// A 1-bit panel smears an anti-aliased edge, and lines split evenly in CSS px
// land between device rows at a fractional DPR (2.0625 on a 300 ppi reader).
// So the e-ink battery is drawn from plain boxes laid out in whole device
// pixels: the nub, the walls and the level lines are 2 device px (1 when that
// does not fit), the gaps are the largest whole number that still fits in 1em
// (1 device px is a last resort, only when nothing looser fits at all), and
// the glyph is as tall as that adds up to.
const EINK_MAX_LINES = 4;
const EINK_MIN_GAP = 2;
const EINK_EM_TOLERANCE = 2;
const EINK_NUB_WIDTH = 6;
const EINK_NUB_HEIGHT = 2;
// The smallest em the glyph can be drawn in, in device px (one line, 1 px
// walls and gaps). A smaller em clamps to it: a slightly oversized glyph
// keeps the battery visible at extreme zoom-outs (e.g. 8 px at DPR 0.5)
// instead of dropping the status or its glyph.
const EINK_MIN_EM = 5;
// The two charge anchors of the e-ink glyph: empty at or below 20% (the
// low-battery point), full at or above 80% (the charge-to-80 point).
const EINK_EMPTY_LEVEL = 20;
const EINK_FULL_LEVEL = 80;

/** Never `null`: an em below EINK_MIN_EM is clamped to it rather than
    dropped, so the battery stays visible at any em. */
export const getEinkBatteryLayout = (fontSize: number, dpr: number): EinkBatteryLayout => {
  const em = Math.max(fontSize * dpr, EINK_MIN_EM);
  // The design minimum gap first; a one-pixel gap is a last resort for tiny
  // em (e.g. 8 px at a browser-zoomed DPR of 0.75) where nothing looser fits.
  for (const minGap of [EINK_MIN_GAP, 1]) {
    for (let count = EINK_MAX_LINES; count >= 1; count--) {
      for (const wall of [2, 1]) {
        for (const thick of [2, 1]) {
          const frame = EINK_NUB_HEIGHT + 2 * wall;
          const gap = Math.floor((em + EINK_EM_TOLERANCE - frame - count * thick) / (count + 1));
          if (gap < minGap) continue;
          const height = frame + count * thick + (count + 1) * gap;
          const width = 2 * Math.max(4, Math.round(height * 0.31));
          return {
            width,
            height,
            nub: {
              x: (width - EINK_NUB_WIDTH) / 2,
              y: 0,
              width: EINK_NUB_WIDTH,
              height: EINK_NUB_HEIGHT,
            },
            top: { x: 0, y: EINK_NUB_HEIGHT, width, height: wall },
            bottom: { x: 0, y: height - wall, width, height: wall },
            left: { x: 0, y: EINK_NUB_HEIGHT + wall, width: wall, height: height - frame },
            right: {
              x: width - wall,
              y: EINK_NUB_HEIGHT + wall,
              width: wall,
              height: height - frame,
            },
            line: { x: wall, width: width - 2 * wall, height: thick },
            lineYs: Array.from(
              { length: count },
              (_, i) => height - wall - gap - thick - i * (gap + thick),
            ),
          };
        }
      }
    }
  }
  // Unreachable: with the em clamped above, count = 1 with 1 px walls, line
  // and gap always fits the 1 px minimum-gap pass.
  throw new Error('e-ink battery layout: no layout fit a clamped em');
};

const deviceSize = (devicePx: number, dpr: number) => devicePx / dpr;

/** Lines lit at a charge: none at or below the 20% low-battery point and all
    at or above the 80% charge-to-80 point, whatever number of lines the em
    fits; between the two anchors the lines light in proportion (with four
    lines, one per 20% strip). A reduced glyph (see getEinkBatteryLayout)
    must not read empty just above 20%. */
export const getEinkLitLines = (level: number, lineCount: number): number => {
  if (lineCount === 0 || level <= EINK_EMPTY_LEVEL) return 0;
  if (level >= EINK_FULL_LEVEL) return lineCount;
  return (
    1 +
    Math.floor(
      ((level - EINK_EMPTY_LEVEL) * (lineCount - 1)) / (EINK_FULL_LEVEL - EINK_EMPTY_LEVEL),
    )
  );
};

const EinkBattery: React.FC<{
  layout: EinkBatteryLayout;
  dpr: number;
  /** How many of the level lines are lit, from the bottom up. */
  lit: number;
}> = ({ layout, dpr, lit }) => {
  const box = ({ x, y, width, height }: DeviceRect): React.CSSProperties => ({
    left: deviceSize(x, dpr),
    top: deviceSize(y, dpr),
    width: deviceSize(width, dpr),
    height: deviceSize(height, dpr),
  });
  const piece = 'absolute bg-current';
  return (
    <span
      className='eink-battery relative inline-block'
      style={{ width: deviceSize(layout.width, dpr), height: deviceSize(layout.height, dpr) }}
    >
      <i className={piece} style={box(layout.nub)} />
      <i className={piece} style={box(layout.top)} />
      <i className={piece} style={box(layout.bottom)} />
      <i className={piece} style={box(layout.left)} />
      <i className={piece} style={box(layout.right)} />
      {layout.lineYs.slice(0, lit).map((y) => (
        <i key={y} className={piece} style={box({ ...layout.line, y })} />
      ))}
    </span>
  );
};

const StatusInfo: React.FC<StatusInfoProps> = ({
  showTime,
  use24Hour = true,
  showBattery,
  showBatteryPercentage,
  isVertical,
  isEink,
  className,
  inheritTextColor,
  fontSize,
  style,
}) => {
  const formattedTime = useCurrentTime(showTime, use24Hour);
  const batteryLevel = useCurrentBatteryStatus(showBattery);
  const dpr = useDevicePixelRatio();

  if (!showTime && !showBattery) return null;

  const einkBattery = isEink ? getEinkBatteryLayout(fontSize, dpr) : null;
  // Both the in-fill SVG number and the e-ink number beside the glyph follow
  // the footer color (#6794) and stay horizontal in a vertical column.
  const percentageColorClass = inheritTextColor ? undefined : 'text-base-content';
  const verticalTextClass = isVertical && '[writing-mode:horizontal-tb]';
  // Drawn in the icon's own coordinates: the baseline sits half of Inter's cap
  // height (0.7275em) below the body's middle (y 6), so the digits center on
  // the body whatever ascent and descent the engine reads. A line box centered
  // in the icon followed those metrics, up to a pixel high in CEF on Linux.
  const percentage = () => (
    <text
      x='11'
      y='8.9'
      textAnchor='middle'
      fill='currentColor'
      className={clsx(
        'battery-percentage text-[8px] font-medium',
        percentageColorClass,
        verticalTextClass,
      )}
    >
      {batteryLevel}
    </text>
  );
  // With four lines, one line lights per 20% strip of the capacity; the 20%
  // and 80% anchors and the proportional filling between them live in
  // getEinkLitLines.
  const lineCount = einkBattery?.lineYs.length ?? 0;
  const lit = getEinkLitLines(batteryLevel ?? 0, lineCount);

  return (
    <div
      className={clsx(
        'status-bar flex shrink-0 items-center gap-2 whitespace-nowrap tabular-nums',
        isVertical ? 'my-auto' : 'flex-row',
        className,
      )}
      style={style}
    >
      {showTime && <span>{formattedTime}</span>}
      {showBattery && batteryLevel !== null && einkBattery && (
        // Vertical reading stands the pair in a column, the glyph above the
        // upright digits. The glyph itself is never rotated: a transform
        // would land its boxes between device rows and smear the lines on a
        // 1-bit panel (see the layout comment on getEinkBatteryLayout). The
        // wrapper also pins a horizontal writing mode: this component sits in
        // .progressinfo's vertical-rl column, where a flex column would
        // otherwise resolve to the HORIZONTAL axis and lay the pair out
        // sideways.
        <span
          className={clsx(
            'inline-flex items-center gap-[0.25em]',
            isVertical && 'flex-col [writing-mode:horizontal-tb]',
          )}
        >
          <EinkBattery layout={einkBattery} dpr={dpr} lit={lit} />
          {showBatteryPercentage && (
            <span className={clsx(verticalTextClass, percentageColorClass)}>{batteryLevel}</span>
          )}
        </span>
      )}
      {/* Without eink mode. An eink layout failure never falls back here: a
          translucent SVG is exactly the grey paint this branch removes. */}
      {showBattery && batteryLevel !== null && !isEink && (
        <span
          className={clsx(
            'relative inline-flex items-center justify-center',
            isVertical ? 'my-[6.5px] rotate-90' : 'translate-y-[-0.5px]',
          )}
        >
          <svg width='25' height='12' viewBox='0 0 25 12' fill='none'>
            <rect
              x='0.5'
              y='0.5'
              width='21'
              height='11'
              rx='2'
              stroke='currentColor'
              strokeWidth='1'
              opacity='0.75'
            />
            <rect
              x='0.5'
              y='0.5'
              width={(batteryLevel / 100) * 21}
              height='11'
              rx='1'
              fill='currentColor'
              opacity='0.3'
            />
            <path
              d='M23 4V8C23.8 8 24 7 24 6C24 5 23.8 4 23 4Z'
              fill='currentColor'
              opacity='0.75'
            />
            {/* The fill behind the number is currentColor at 30% opacity -- a
                mid tone in any theme, which themed text reads against. */}
            {showBatteryPercentage && percentage()}
          </svg>
        </span>
      )}
    </div>
  );
};

export default StatusInfo;
