import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { makePDF } from 'foliate-js/pdf.js';
import { Overlayer } from 'foliate-js/overlayer.js';
import { applyAheadMask } from '@/utils/aheadMask';
import { readPDFPageColors } from '@/utils/pdfPageColor';
import { applyFixedlayoutStyles, getPDFPageColors, type ThemeCode } from '@/utils/style';
import { DEFAULT_BOOK_STYLE, DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { ViewSettings } from '@/types/book';

type PDFBook = {
  sections: {
    load: () => Promise<{
      src: string;
      onZoom: (options: { doc: Document; scale: number; pageColors?: object }) => Promise<void>;
    }>;
  }[];
  destroy: () => void;
};

const SIZE = 240;
const BAND = 80;
// Paper and ink of the bands a page is printed in, from its top.
const BANDS = [
  ['1 1 1', '0 0 0'],
  ['.1 .11 .14', '.9 .9 .9'],
  ['.7 .1 .15', '1 1 1'],
];
const DARK_PAGE = [BANDS[1]!, BANDS[1]!, BANDS[1]!];
const RULED_PAGE = [[...BANDS[0]!, 'ruled'], BANDS[0]!, BANDS[0]!];
const makePage = async (bands: string[][]) => {
  const content = bands
    .map(([paper, ink, ruled], i) => {
      const y = SIZE - BAND * (i + 1);
      // Table rules along the top and bottom of the line's box.
      const rules = ruled ? `0 g 0 ${y + 24} ${SIZE} 2.5 re 0 ${y + 51.5} ${SIZE} 2.5 re f ` : '';
      return `${paper} rg 0 ${y} ${SIZE} ${BAND} re f ${rules}BT /F1 20 Tf ${ink} rg 30 ${y + 35} Td (Unread words) Tj ET`;
    })
    .join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${SIZE} ${SIZE}] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.join('')}trailer << /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return (await makePDF(new File([pdf], 'page.pdf'))) as unknown as PDFBook;
};

const light = { bg: '#f1e8d0', fg: '#5b4636', primary: '#0066cc', isDarkMode: false } as ThemeCode;
const dark = { bg: '#222222', fg: '#e0e0e0', primary: '#77bbee', isDarkMode: true } as ThemeCode;
const black = { ...dark, bg: '#000000' };

let host: HTMLElement | null = null;
afterEach(() => host?.remove());

// Draws a page as the reader does, with an overlayer, and hands both to `check`.
const withPage = async <T>(
  bands: string[][],
  scale: number,
  theme: ThemeCode,
  settings: Partial<ViewSettings>,
  check: (doc: Document, overlayer: Overlayer, zoom: (scale: number) => Promise<void>) => T,
) => {
  const vs = { ...DEFAULT_BOOK_STYLE, ...DEFAULT_VIEW_CONFIG, ...settings } as ViewSettings;
  const book = await makePage(bands);
  try {
    const { src, onZoom } = await book.sections[0]!.load();
    host = document.createElement('div');
    host.style.cssText = `position:relative;width:${SIZE * scale}px;height:${SIZE * scale}px`;
    const frame = document.createElement('iframe');
    frame.style.cssText = 'border:0;width:100%;height:100%';
    host.append(frame);
    const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
    frame.src = src;
    document.body.append(host);
    await loaded;
    const doc = frame.contentDocument!;
    applyFixedlayoutStyles(doc, vs, theme, 'PDF');
    const pageColors = getPDFPageColors(vs, theme);
    const zoom = (scale: number) => onZoom({ doc, scale, pageColors });
    await zoom(scale);
    const overlayer = new Overlayer(doc);
    host.append(overlayer.element as SVGSVGElement);
    return await check(doc, overlayer, zoom);
  } finally {
    host?.remove();
    book.destroy();
  }
};

// Covers what follows the start of `node`.
const maskFrom = (node: Node, doc: Document, overlayer: Overlayer, theme: ThemeCode) => {
  const start = doc.createRange();
  start.setStart(node, 0);
  const view = { renderer: { getContents: () => [{ doc, index: 0, overlayer }] } };
  applyAheadMask(view, start, 0, theme.bg);
};

// How far each band's line is from the bare paper above it, at its worst pixel.
const measureBands = async () => {
  const shot = new Image();
  shot.src = `data:image/png;base64,${await page.screenshot({ element: host!, save: false, base64: true })}`;
  await shot.decode();
  const read = document.createElement('canvas');
  read.width = shot.width;
  read.height = shot.height;
  const ctx = read.getContext('2d')!;
  ctx.drawImage(shot, 0, 0);
  const k = shot.width / SIZE;
  return BANDS.map((_, i) => {
    const line = ctx.getImageData(20 * k, (BAND * i + 20) * k, 180 * k, 50 * k).data;
    const bare = ctx.getImageData(100 * k, (BAND * i + 5) * k, 1, 1).data;
    return line.reduce((worst, v, at) => Math.max(worst, Math.abs(v - bare[at % 4]!)), 0);
  });
};

const MODES: [string, ThemeCode, Partial<ViewSettings>][] = [
  ['light', light, {}],
  ['dark', dark, {}],
  ['override light', light, { overrideColor: true }],
  ['override dark', dark, { overrideColor: true }],
  ['override black', black, { overrideColor: true }],
  ['invert', dark, { invertImgColorInDark: true }],
  ['invert override', dark, { invertImgColorInDark: true, overrideColor: true }],
  ['themed light', light, { applyThemeToPDF: true }],
  ['themed dark', dark, { applyThemeToPDF: true }],
  ['themed invert', dark, { applyThemeToPDF: true, invertImgColorInDark: true }],
  ['contrast 70', light, { contrast: 70 }],
  ['contrast 150 invert', dark, { contrast: 150, invertImgColorInDark: true }],
  ['contrast 130 override', dark, { contrast: 130, overrideColor: true }],
];

// The mask was white on every page left in its own colors, and took the theme's
// for white paper on the rest, so a dark page or panel showed light boxes.
describe('Hide Text Ahead of Highlight on a PDF page', () => {
  it.each(MODES)('covers a line in the color behind it: %s', async (_, theme, settings) => {
    await withPage(BANDS, 1, theme, settings, async (doc, overlayer) => {
      for (const worst of await measureBands()) expect(worst).toBeGreaterThan(30);
      maskFrom(doc.querySelector('.textLayer')!, doc, overlayer, theme);
      for (const worst of await measureBands()) expect(worst).toBeLessThanOrEqual(2);
    });
  });

  it('covers a whole unread page in its own color where the page ends inside a pixel', async () => {
    await withPage(DARK_PAGE, 1.253, light, {}, (doc, overlayer) => {
      maskFrom(doc.body, doc, overlayer, light);
      const rects = [...(overlayer.element as SVGSVGElement).querySelectorAll('g rect')];
      expect(rects.some((rect) => Number(rect.getAttribute('height')) > SIZE)).toBe(true);
      expect(new Set(rects.map((rect) => rect.getAttribute('fill')))).toEqual(
        new Set(['rgb(26, 28, 36)']),
      );
    });
  });

  it('covers a line between table rules in its paper color', async () => {
    await withPage(RULED_PAGE, 1, light, {}, (doc, overlayer) => {
      maskFrom(doc.querySelector('.textLayer')!, doc, overlayer, light);
      const rects = [...(overlayer.element as SVGSVGElement).querySelectorAll('g rect')];
      expect(new Set(rects.map((rect) => rect.getAttribute('fill')))).toEqual(
        new Set(['rgb(255, 255, 255)']),
      );
    });
  });

  it('keeps the color of a page zoomed after it was covered', async () => {
    await withPage(DARK_PAGE, 1, light, {}, async (doc, overlayer, zoom) => {
      maskFrom(doc.querySelector('.textLayer')!, doc, overlayer, light);
      await zoom(1.5);
      overlayer.redraw();
      const rects = [...(overlayer.element as SVGSVGElement).querySelectorAll('g rect')];
      expect(rects.length).toBeGreaterThan(0);
      expect(new Set(rects.map((rect) => rect.getAttribute('fill')))).toEqual(
        new Set(['rgb(26, 28, 36)']),
      );
    });
  });

  // A page bitmap laid out as pdf.js lays it out, drawn here pixel by pixel.
  const colorOnCanvas = (
    width: number,
    height: number,
    draw: (ctx: CanvasRenderingContext2D) => void,
    box: { left: number; top: number; right: number; bottom: number },
  ) => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const doc = frame.contentDocument!;
    doc.body.style.margin = '0';
    doc.body.innerHTML =
      '<div id="canvas"><canvas></canvas></div><div class="textLayer" data-main-rotation="0"></div>';
    const canvas = doc.querySelector('canvas')!;
    canvas.width = width;
    canvas.height = height;
    canvas.style.cssText = `display: block; width: ${width}px; height: ${height}px`;
    draw(canvas.getContext('2d')!);
    const color = readPDFPageColors(doc)?.colorAt(box);
    frame.remove();
    return color;
  };

  it('covers a box narrower than a pixel of the page sample in its paper color', () => {
    const color = colorOnCanvas(
      4000,
      400,
      (ctx) => {
        ctx.fillStyle = 'rgb(26, 28, 36)';
        ctx.fillRect(0, 0, 4000, 400);
      },
      { left: 103, top: 100, right: 106, bottom: 120 },
    );
    expect(color).toBe('rgb(26, 28, 36)');
  });

  it('covers a whole unread ruled page in its paper color', () => {
    // Rules one pixel high, as often as the samples of a whole page would be.
    const color = colorOnCanvas(
      800,
      800,
      (ctx) => {
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, 800, 800);
        ctx.fillStyle = 'black';
        for (let y = 1; y < 800; y += 13) ctx.fillRect(0, y, 800, 1);
      },
      { left: 0, top: 0, right: 800, bottom: 800 },
    );
    expect(color).toBe('rgb(255, 255, 255)');
  });
});
