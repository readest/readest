// @vitest-environment node
import { afterEach, describe, it, expect, vi } from 'vitest';

import { getOverlayerBlendMode, getOverlayerOpacity } from '@/utils/style';
import { getAnnotationOverlayColor } from '@/app/reader/utils/annotatorUtil';

describe('getOverlayerBlendMode', () => {
  it('multiplies onto a light page so the band darkens the paper', () => {
    expect(getOverlayerBlendMode({ isDarkMode: false, isBwEink: false })).toBe('multiply');
  });

  it('screens onto a dark reflowable page so the band lightens the ink', () => {
    expect(getOverlayerBlendMode({ isDarkMode: true, isBwEink: false })).toBe('screen');
  });

  it('masks with difference on B&W e-ink in either theme', () => {
    expect(getOverlayerBlendMode({ isDarkMode: false, isBwEink: true })).toBe('difference');
    expect(getOverlayerBlendMode({ isDarkMode: true, isBwEink: true })).toBe('difference');
  });

  // #5790 / #5930 / #5943: a PDF keeps the book's own white bitmap in dark mode
  // unless the reader asked us to darken it, and `screen` over white paints no
  // band at all — it only tints the glyphs.
  it('multiplies over a PDF that stays light in dark mode', () => {
    expect(
      getOverlayerBlendMode({
        isDarkMode: true,
        isBwEink: false,
        isFixedLayout: true,
        format: 'PDF',
      }),
    ).toBe('multiply');
  });

  it('screens over a PDF the reader inverted into dark mode', () => {
    expect(
      getOverlayerBlendMode({
        isDarkMode: true,
        isBwEink: false,
        isFixedLayout: true,
        format: 'PDF',
        invertImgColorInDark: true,
      }),
    ).toBe('screen');
  });

  it('screens over a PDF rendered with the theme page colors', () => {
    expect(
      getOverlayerBlendMode({
        isDarkMode: true,
        isBwEink: false,
        isFixedLayout: true,
        format: 'PDF',
        applyThemeToPDF: true,
      }),
    ).toBe('screen');
  });

  it('ignores applyThemeToPDF for comic pages, which are never re-rendered', () => {
    expect(
      getOverlayerBlendMode({
        isDarkMode: true,
        isBwEink: false,
        isFixedLayout: true,
        format: 'CBZ',
        applyThemeToPDF: true,
      }),
    ).toBe('multiply');
  });

  it('still multiplies on a light-theme PDF whatever the darkening settings say', () => {
    expect(
      getOverlayerBlendMode({
        isDarkMode: false,
        isBwEink: false,
        isFixedLayout: true,
        format: 'PDF',
        invertImgColorInDark: true,
        applyThemeToPDF: true,
      }),
    ).toBe('multiply');
  });
});

describe('B&W e-ink highlight in WebKit', () => {
  const UA = {
    'the iOS app':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    'Chrome on iOS':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1',
    'the macOS app':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  };
  const CHROMIUM =
    'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
  const PAGES = {
    light: { page: 0xff, ink: 0x17, isDarkMode: false },
    dark: { page: 0x22, ink: 0xe0, isDarkMode: true },
  };

  afterEach(() => vi.unstubAllGlobals());

  // The text's contrast under the highlight, as drawn when the blend is dropped.
  const unblendedContrast = ({ page, ink, isDarkMode }: (typeof PAGES)['light']) => {
    const color = getAnnotationOverlayColor('highlight', '#facc15', { isBwEink: true, isDarkMode });
    const opacity = getOverlayerOpacity({ isBwEink: true, highlightOpacity: 1 });
    const fill = parseInt(color.slice(1, 3), 16);
    const luminance = (backdrop: number) =>
      ((backdrop * (1 - opacity) + fill * opacity) / 255) ** 2.2 + 0.05;
    const [a, b] = [luminance(page), luminance(ink)];
    return { text: Math.max(a, b) / Math.min(a, b), band: fill !== page };
  };

  // A table that scrolls, or anything else composited in the chapter, makes
  // WebKit drop the overlay's blend, so a fill that counts on it hides the text.
  for (const [name, userAgent] of Object.entries(UA)) {
    for (const [theme, colors] of Object.entries(PAGES)) {
      it(`keeps the text readable without a blend on a ${theme} page in ${name}`, () => {
        vi.stubGlobal('navigator', { userAgent });
        const { text, band } = unblendedContrast(colors);
        expect(text).toBeGreaterThan(4.5);
        expect(band).toBe(true);
        expect(getOverlayerBlendMode({ isDarkMode: colors.isDarkMode, isBwEink: true })).toBe(
          'normal',
        );
      });
    }
  }

  it('keeps the inversion mask in Chromium, where the blend holds', () => {
    vi.stubGlobal('navigator', { userAgent: CHROMIUM });
    expect(getOverlayerBlendMode({ isDarkMode: false, isBwEink: true })).toBe('difference');
    expect(getOverlayerOpacity({ isBwEink: true, highlightOpacity: 0.4 })).toBe(1);
    expect(
      getAnnotationOverlayColor('highlight', '#facc15', { isBwEink: true, isDarkMode: true }),
    ).toBe('#ffffff');
  });

  it("keeps the reader's own color, opacity and blend off B&W e-ink", () => {
    vi.stubGlobal('navigator', { userAgent: UA['the iOS app'] });
    const colorMode = { isBwEink: false, isDarkMode: false };
    expect(getOverlayerBlendMode(colorMode)).toBe('multiply');
    expect(getOverlayerOpacity({ isBwEink: false, highlightOpacity: 0.7 })).toBe(0.7);
    expect(getAnnotationOverlayColor('highlight', '#facc15', colorMode)).toBe('#facc15');
  });
});
