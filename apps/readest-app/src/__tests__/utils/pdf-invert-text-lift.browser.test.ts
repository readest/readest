import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { applyFixedlayoutStyles, type ThemeCode } from '@/utils/style';
import {
  DEFAULT_BOOK_STYLE,
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_SCREEN_CONFIG,
} from '@/services/constants';
import type { BookFormat, ViewSettings } from '@/types/book';

const settings = {
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_BOOK_FONT,
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_LANGUAGE,
  ...DEFAULT_VIEW_CONFIG,
  ...DEFAULT_TTS_CONFIG,
  ...DEFAULT_TRANSLATOR_CONFIG,
  ...DEFAULT_ANNOTATOR_CONFIG,
  ...DEFAULT_SCREEN_CONFIG,
  invertImgColorInDark: true,
} as ViewSettings;
const darkTheme = {
  bg: '#222222',
  fg: '#e0e0e0',
  primary: '#3366cc',
  isDarkMode: true,
  palette: {},
} as ThemeCode;

// Paper, ink, the gray of a glyph's anti-aliased edge, and the off-white paper
// of a scanned page, as a rendered page holds them before dark mode inverts it.
const PAPER = 255;
const INK = 0;
const EDGE = 147;
const SCAN_PAPER = 230;
const TONES = [PAPER, INK, EDGE, SCAN_PAPER];
const BLOCK = 10;

// A page canvas holding those tones, styled as the reader styles a page
// of this format, read back from a screenshot of the composited frame.
const renderInvertedPage = async (format: BookFormat) => {
  const frame = document.createElement('iframe');
  frame.style.cssText = `border:0;width:${BLOCK * TONES.length}px;height:${BLOCK}px`;
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument!;
    doc.body.style.margin = '0';
    const canvas = doc.createElement('canvas');
    canvas.width = BLOCK * TONES.length;
    canvas.height = BLOCK;
    canvas.style.display = 'block';
    const ctx = canvas.getContext('2d')!;
    TONES.forEach((tone, i) => {
      ctx.fillStyle = `rgb(${tone}, ${tone}, ${tone})`;
      ctx.fillRect(i * BLOCK, 0, BLOCK, BLOCK);
    });
    doc.body.appendChild(canvas);
    applyFixedlayoutStyles(doc, settings, darkTheme, format);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const shot = await page.screenshot({ element: frame, save: false, base64: true });
    const image = new Image();
    image.src = `data:image/png;base64,${shot}`;
    await image.decode();
    const read = document.createElement('canvas');
    read.width = image.width;
    read.height = image.height;
    const readCtx = read.getContext('2d')!;
    readCtx.drawImage(image, 0, 0);
    const scale = image.width / (BLOCK * TONES.length);
    const at = (i: number) =>
      readCtx.getImageData(
        Math.floor((i + 0.5) * BLOCK * scale),
        Math.floor(image.height / 2),
        1,
        1,
      ).data[0]!;
    return { paper: at(0), ink: at(1), edge: at(2), scanPaper: at(3) };
  } finally {
    frame.remove();
  }
};

// Inverting a page gives its white text the anti-aliasing of black text, which
// is thinner and dimmer at the edges than text drawn light from the start
// (#8705). The page keeps black paper and white ink, and the edge between them
// is lifted toward the light text the browser draws itself. The dark end is
// left as inverted, so a scanned page's paper doesn't turn gray.
describe('inverted PDF text in dark mode (#8705)', () => {
  it('lifts the anti-aliased edges of inverted PDF text', async () => {
    const { paper, ink, edge } = await renderInvertedPage('PDF');
    expect(paper).toBe(0);
    expect(ink).toBe(255);
    // a plain inversion leaves this edge at 255 - 147 = 108
    expect(edge).toBeGreaterThanOrEqual(120);
  });

  it('keeps the paper of a scanned page as dark as a plain inversion', async () => {
    const { scanPaper } = await renderInvertedPage('PDF');
    expect(Math.abs(scanPaper - (255 - SCAN_PAPER))).toBeLessThanOrEqual(1);
  });

  it('leaves inverted comic pages as a plain inversion', async () => {
    const { paper, ink, edge } = await renderInvertedPage('CBZ');
    expect(paper).toBe(0);
    expect(ink).toBe(255);
    expect(Math.abs(edge - (255 - EDGE))).toBeLessThanOrEqual(1);
  });
});
