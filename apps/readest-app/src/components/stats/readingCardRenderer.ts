import type { TranslationFunc } from '@/hooks/useTranslation';
import type { ReadingCard } from '@/services/statistics/readingStats';
import type { StatBook } from '@/types/statistics';
import { formatDuration } from '@/utils/duration';
import {
  QUOTE_CARD_COLORS,
  type QuoteCardColors,
  ellipsize,
  fitTextBlock,
  getTextDirection,
} from '@/utils/quoteCard';

export type CardLayout = 'paper' | 'tracker' | 'glass';
export type CardShape = 'landscape' | 'story' | 'sticker';

interface CardOptions {
  book: StatBook;
  card: ReadingCard;
  streak: number;
  period: 'session' | 'week';
  layout: CardLayout;
  shape: CardShape;
  colors: QuoteCardColors;
  cover?: HTMLImageElement;
  photo?: HTMLImageElement;
  quote: string;
  locale: string;
}

// Render at export resolution. The canvas itself is the preview.
export function drawReadingCard(
  canvas: HTMLCanvasElement,
  options: CardOptions,
  _: TranslationFunc,
) {
  const { book, card, streak, period, layout, shape, colors, cover, photo, quote, locale } =
    options;
  const story = shape === 'story';
  const paper = layout === 'paper';
  const glass = layout === 'glass';
  const w = story ? 1080 : 1620;
  const h = story ? 1920 : 1080;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  const { fg: ink, bg: base, accent } = colors;
  const dark = colors === QUOTE_CARD_COLORS.night;
  const sans = 'system-ui, sans-serif';
  const serif = 'Georgia, "Noto Serif", serif';
  const pad = 88;
  const width = w - 2 * pad;
  const box = (
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
    color: string,
  ) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, width, height, radius);
    else ctx.rect(x, y, width, height);
    ctx.fill();
  };
  const text = (
    s: string,
    x: number,
    y: number,
    size: number,
    max: number,
    weight = 500,
    color = ink,
    align: CanvasTextAlign = 'left',
    family = sans,
  ) => {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px ${family}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.direction = getTextDirection(s);
    ctx.fillText(s, x, y, max);
  };
  const measure = (s: string, font: string) => {
    ctx.font = font;
    return ctx.measureText(s).width;
  };
  const block = (
    s: string,
    x: number,
    y: number,
    width: number,
    height: number,
    maxSize: number,
    family: string,
    center = false,
  ) => {
    const b = fitTextBlock(
      {
        paragraphs: [[{ text: s.slice(0, 512).replace(/\s+/g, ' ') }]],
        width,
        minSize: 32,
        maxSize,
        fontFor: (size) => `600 ${size}px ${family}`,
        lineHeight: 1.12,
        paragraphGap: 0,
      },
      measure,
      { maxHeight: height },
    );
    for (const line of b.lines)
      text(
        line.text,
        center ? x + width / 2 : x,
        y + line.y,
        b.fontSize,
        width,
        600,
        ink,
        center ? 'center' : 'left',
        family,
      );
    return b.height;
  };
  const { days, progress } = card;
  const { seconds, pages } = card[period];
  const date = (d: Date) => d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  const range =
    period === 'week'
      ? date(days[0]!.date) + ' – ' + date(days[6]!.date)
      : card.date.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
  const duration =
    seconds < 60 ? _('{{seconds}}s', { seconds }) : formatDuration(Math.floor(seconds / 60), _);
  const label = period === 'week' ? _('Weekly Recap') : _('Last Session');
  const withQuote = paper && !!quote.trim();
  const compact = !paper || withQuote;
  const back = photo;
  const edge = shape === 'sticker' ? 32 : 0;
  box(edge, edge, w - edge * 2, h - edge * 2, edge * 2, base);
  ctx.clip();
  if (back) {
    const scale = Math.max(w / back.naturalWidth, h / back.naturalHeight);
    const sw = w / scale,
      sh = h / scale;
    ctx.drawImage(
      back,
      (back.naturalWidth - sw) / 2,
      (back.naturalHeight - sh) / 2,
      sw,
      sh,
      0,
      0,
      w,
      h,
    );
    ctx.globalAlpha = glass ? 0.76 : 0.87;
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;
  }

  if (glass) {
    if (cover && !photo) {
      // Sample just the colors so lettering on the cover stays out of the backdrop.
      const sample = document.createElement('canvas');
      sample.width = sample.height = 4;
      sample.getContext('2d')?.drawImage(cover, 0, 0, 4, 4);
      ctx.globalAlpha = 0.27;
      ctx.drawImage(sample, 0, 0, w, h);
      ctx.globalAlpha = 1;
    }
    const tint = ctx.createLinearGradient(0, 0, w, h);
    tint.addColorStop(0, accent + '38');
    tint.addColorStop(0.55, base + '80');
    tint.addColorStop(1, accent + '28');
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, w, h);
  }
  // A ribbon at the fore edge, clear of the book and the date.
  const ribbon = w - pad - 82;
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.moveTo(ribbon, edge);
  ctx.lineTo(ribbon + 82, edge);
  ctx.lineTo(ribbon + 82, 154);
  ctx.lineTo(ribbon + 41, 126);
  ctx.lineTo(ribbon, 154);
  ctx.fill();
  text('Readest', pad, 113, 54, width * 0.4, 700, ink, 'left', serif);
  text(range, ribbon - 46, 113, 41, width * 0.55, 500, ink, 'right');
  const top = 212;
  const coverH = story ? 510 : compact ? 399 : 504;
  const coverW = cover ? Math.min(430, (coverH * cover.naturalWidth) / cover.naturalHeight) : 0;
  if (cover) {
    const ch = (coverW * cover.naturalHeight) / cover.naturalWidth;
    const left = story ? (w - coverW) / 2 : pad;
    const y = top + (coverH - ch) / 2;
    ctx.save();
    ctx.shadowColor = '#160b013d';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 15;
    box(left, y, coverW, ch, 10, base);
    ctx.clip();
    ctx.shadowColor = 'transparent';
    ctx.drawImage(cover, left, y, coverW, ch);
    ctx.restore();
  }
  const x = pad + (coverW && !story ? coverW + 70 : 0);
  const tw = w - pad - x;
  const middle = story ? w / 2 : x;
  const titleY = story ? (cover ? 803 : 485) : 210;
  const align = story ? 'center' : 'left';
  text(label, middle, titleY, 42, tw, 600, ink, align);
  const titleHeight = block(
    book.title,
    x,
    titleY + 56,
    tw,
    story ? 210 : compact ? 158 : 203,
    story ? 80 : 88,
    paper ? serif : sans,
    story,
  );
  // The canvas squeezes a line past its room, a long list of authors until it can't be read.
  const authors = ellipsize(book.authors.slice(0, 512), `400 45px ${sans}`, tw, measure);
  text(authors, middle, titleY + titleHeight + 105, 45, tw, 400, ink, align);
  const bottom = story ? 1246 : compact ? 582 : 676;
  if (progress !== null) {
    const bar = tw - 157;
    box(x, bottom - 11, bar, 22, 11, ink + '28');
    if (progress > 0) box(x, bottom - 11, bar * progress, 22, 11, accent);
    text(
      progress.toLocaleString(locale, { style: 'percent' }),
      w - pad,
      bottom,
      46,
      145,
      650,
      ink,
      'right',
    );
  }
  const metricsY = story ? 1430 : compact ? 747 : 858;
  const fields = [
    [duration, _('Reading Time')],
    [pages.toLocaleString(locale), _('Pages Read')],
    ...(!paper && card[period].showPace
      ? [
          [
            ((pages * 3600) / seconds).toLocaleString(locale, { maximumFractionDigits: 1 }),
            _('Pages per Hour'),
          ] as const,
        ]
      : []),
    [streak.toLocaleString(locale), _('Current Streak')],
  ] as const;
  const columns = story && fields.length === 4 ? 2 : fields.length;
  const col = width / columns;
  const offset = paper && !withQuote ? (story ? 55 : 34) : 0;
  if (paper) box(pad, metricsY - 101, width, 2, 0, ink + '42');
  for (const [i, [value, name]] of fields.entries()) {
    const cx = pad + col * ((i % columns) + 0.5);
    const cy = metricsY + Math.floor(i / columns) * 184 + offset;
    if (glass) box(cx - col / 2 + 8, cy - 84, col - 16, 166, 34, dark ? '#00000060' : '#ffffffab');
    if (paper && i) box(cx - col / 2, cy - 48, 2, 114, 0, ink + '38');
    text(value, cx, cy - 23, paper ? 85 : 71, col - 34, 700, ink, 'center', paper ? serif : sans);
    text(name, cx, cy + 50, 38, col - 24, 500, ink, 'center');
  }
  if (withQuote) {
    block(
      '“' + quote.trim() + '”',
      pad,
      story ? 1564 : 867,
      width,
      story ? 260 : 144,
      story ? 51 : 48,
      serif,
      true,
    );
  } else if (!paper) {
    const max = Math.max(1, ...days.map((day) => day.seconds));
    const step = width / 7;
    const floor = h - (story ? 145 : 107);
    for (const [i, day] of days.entries()) {
      const cx = pad + step * (i + 0.5);
      const size = Math.max(5, (day.seconds / max) * (story ? (columns === 2 ? 65 : 205) : 100));
      box(cx - step * 0.32, floor - size, step * 0.64, size, 7, day.seconds ? accent : ink + '38');
      text(
        day.date.toLocaleDateString(locale, { weekday: 'short' }),
        cx,
        floor + 35,
        32,
        step - 12,
        500,
        ink,
        'center',
      );
    }
  }
  ctx.restore();
  return [
    book.title,
    book.authors,
    label,
    range,
    ...fields.map(([v, n]) => n + ' ' + v),
    ...(withQuote ? [quote] : []),
  ].join(', ');
}
