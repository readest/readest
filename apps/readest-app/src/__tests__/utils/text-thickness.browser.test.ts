// Extra Thickness draws a stroke around the glyphs, so that a font with one
// weight gets thicker too (#9014).
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { getStyles, transformStylesheet } from '@/utils/style';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_VIEW_CONFIG,
} from '@/services/constants';
import type { ViewSettings } from '@/types/book';

const frames: HTMLIFrameElement[] = [];
afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
});

const render = (settings: Partial<ViewSettings>, body: string, bookCSS = '') => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width: 600px; height: 60px; border: 0';
  document.body.append(frame);
  frames.push(frame);
  const doc = frame.contentDocument!;
  const book = doc.createElement('style');
  book.textContent = transformStylesheet(bookCSS, 600, 60, false);
  const reader = doc.createElement('style');
  reader.textContent = getStyles({
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
    defaultFontSize: 20,
    ...settings,
  } as ViewSettings);
  doc.head.append(book, reader);
  doc.body.innerHTML = body;
  return {
    frame,
    style: (selector: string) =>
      frame.contentWindow!.getComputedStyle(doc.querySelector(selector)!),
  };
};

const strokeWidth = (style: CSSStyleDeclaration) => parseFloat(style.webkitTextStrokeWidth);

/** How far the frame is from its background, summed over every pixel. */
const inkOf = async (frame: HTMLIFrameElement) => {
  const shot = await page.screenshot({ element: frame, save: false, base64: true });
  const image = new Image();
  image.src = `data:image/png;base64,${shot}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let ink = 0;
  for (let i = 0; i < data.length; i += 4) ink += Math.abs(data[i + 1]! - data[1]!);
  return ink;
};

describe('Extra Thickness on book pages (#9014)', () => {
  // On a Mac, WebKit smooths fonts and stops doing so for stroked text, so the
  // first steps came out thinner than no stroke at all.
  it.each([
    'light',
    'dark',
  ])('makes the text heavier with every step on a %s page', async (mode) => {
    const colors =
      mode === 'dark' ? 'background: #222; color: #ddd' : 'background: #fff; color: #222';
    const inks: number[] = [];
    for (const textThickness of [0, 1, 2, 4, 7, 10]) {
      const { frame } = render(
        { textThickness, serifFont: 'Georgia' },
        `<p style="${colors}; margin: 0">The quick brown fox jumps over it</p>`,
      );
      inks.push(await inkOf(frame));
      frame.remove();
    }
    expect(inks[0]).toBeGreaterThan(0);
    for (let i = 1; i < inks.length; i++) {
      expect(inks[i], `step ${i} of ${inks}`).toBeGreaterThan(inks[i - 1]!);
    }
  });

  it('keeps the lines where they were', () => {
    const text = `<p>${'The quick brown fox jumps over the lazy dog. '.repeat(12)}</p>`;
    const rects = [0, 10].map((textThickness) => {
      const { frame } = render({ textThickness }, text);
      const doc = frame.contentDocument!;
      const range = doc.createRange();
      range.selectNodeContents(doc.querySelector('p')!);
      return [...range.getClientRects()].map((r) => [r.x, r.y, r.width, r.height]);
    });
    expect(rects[0]!.length).toBeGreaterThan(3);
    expect(rects[1]).toEqual(rects[0]);
  });

  it('follows the font size and the color of the text', () => {
    const { style } = render(
      { textThickness: 4 },
      '<p>A <a href="#" style="color: red">link</a></p>',
    );
    expect(strokeWidth(style('p'))).toBeCloseTo(0.4);
    expect(strokeWidth(style('a'))).toBeCloseTo(0.4);
    expect(style('a').webkitTextStrokeColor).toBe('rgb(255, 0, 0)');
  });

  it('is finer on furigana, in step with its size', () => {
    const { style } = render(
      { textThickness: 4 },
      '<p><ruby>漢<rt style="font-size: 10px">かん</rt></ruby></p>',
    );
    expect(strokeWidth(style('rt'))).toBeCloseTo(0.2);
  });

  it("leaves the book's outlined text alone", () => {
    const { style } = render(
      { textThickness: 4 },
      '<h1>Title</h1><h2>Part</h2><h3 style="-webkit-text-stroke: 2px red">Chapter</h3>',
      'h1 { -webkit-text-stroke: 2px red; } h2 { paint-order: stroke; -webkit-text-stroke: 2px red; }',
    );
    expect(strokeWidth(style('h1'))).toBe(2);
    // Drawn first, the stroke would lose its inner half to the letters.
    expect(style('h1').paintOrder).toBe('normal');
    expect(style('h3').paintOrder).toBe('normal');
    expect(style('h2').paintOrder).toMatch(/^stroke/);
  });

  it("leaves the book's drawings alone", () => {
    const shape = '<circle r="9" stroke="red" stroke-width="6" />';
    const { style } = render(
      { textThickness: 4 },
      `<svg id="plain">${shape}</svg><svg id="attribute" paint-order="stroke">${shape}</svg>` +
        `<svg id="rule">${shape}</svg>`,
      '#rule { paint-order: stroke; }',
    );
    expect(style('#plain circle').paintOrder).toBe('normal');
    expect(style('#attribute circle').paintOrder).toMatch(/^stroke/);
    expect(style('#rule circle').paintOrder).toMatch(/^stroke/);
  });

  it('comes on top of Slightly Heavier dialogue', () => {
    const { style } = render(
      { textThickness: 4, dialogueHighlightWeight: 'slightly-heavier' },
      '<p>She said <span class="readest-dialogue">“Hello.”</span></p>',
    );
    expect(strokeWidth(style('p'))).toBeCloseTo(0.4);
    expect(strokeWidth(style('.readest-dialogue'))).toBeCloseTo(0.6);
  });
});

describe('Slightly Heavier dialogue', () => {
  // On a Mac, WebKit drew it lighter than the text around it.
  it.each(['light', 'dark'])('is heavier than other text on a %s page', async (mode) => {
    const colors =
      mode === 'dark' ? 'background: #222; color: #ddd' : 'background: #fff; color: #222';
    const inks: number[] = [];
    for (const dialogueHighlightWeight of ['normal', 'slightly-heavier'] as const) {
      const { frame } = render(
        { dialogueHighlightWeight, serifFont: 'Georgia' },
        `<p style="${colors}; margin: 0"><span class="readest-dialogue">“The quick brown fox jumps over it”</span></p>`,
      );
      inks.push(await inkOf(frame));
      frame.remove();
    }
    expect(inks[0]).toBeGreaterThan(0);
    expect(inks[1]).toBeGreaterThan(inks[0]!);
  });

  it("leaves the book's drawings and outlined text in it alone", () => {
    const shape = '<circle r="9" stroke="red" stroke-width="6" />';
    const { style } = render(
      { dialogueHighlightWeight: 'slightly-heavier', dialogueHighlightItalic: true },
      `<p class="readest-dialogue-block">— Look: <svg id="plain">${shape}</svg>` +
        `<svg id="attribute" paint-order="stroke">${shape}</svg>` +
        '<b style="-webkit-text-stroke: 2px red">here</b></p>' +
        `<div style="paint-order: stroke"><svg id="outside">${shape}</svg></div>` +
        `<i><svg id="italic">${shape}</svg></i>`,
    );
    expect(style('p').paintOrder).toMatch(/^stroke/);
    expect(style('#plain circle').paintOrder).toBe('normal');
    expect(style('#attribute circle').paintOrder).toMatch(/^stroke/);
    expect(style('b').paintOrder).toBe('normal');
    expect(style('#italic circle').paintOrder).toBe('normal');
    expect(style('#outside circle').paintOrder).toMatch(/^stroke/);
  });
});
