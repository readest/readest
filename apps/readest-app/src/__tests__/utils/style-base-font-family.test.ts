// @vitest-environment node
import { describe, it, expect } from 'vitest';

import { getBaseFontFamily, getFontFamilies } from '@/utils/style';
import { ViewSettings } from '@/types/book';
import { DEFAULT_BOOK_FONT } from '@/services/constants';

/** Build a minimal ViewSettings carrying just the font fields under test. */
function makeFontSettings(overrides: Partial<ViewSettings> = {}): ViewSettings {
  return {
    ...DEFAULT_BOOK_FONT,
    ...overrides,
  } as ViewSettings;
}

describe('getBaseFontFamily', () => {
  it('returns the serif chain when defaultFont is "Serif"', () => {
    const vs = makeFontSettings({ defaultFont: 'Serif', serifFont: 'Bitter' });
    const family = getBaseFontFamily(vs);
    // The chosen serif typeface leads the chain and it ends with the generic.
    expect(family.trimStart().startsWith('"Bitter"')).toBe(true);
    expect(family.trimEnd().endsWith('serif')).toBe(true);
    expect(family).not.toContain('sans-serif"');
  });

  it('returns the sans-serif chain when defaultFont is "Sans-serif"', () => {
    const vs = makeFontSettings({ defaultFont: 'Sans-serif', sansSerifFont: 'Roboto' });
    const family = getBaseFontFamily(vs);
    expect(family.trimStart().startsWith('"Roboto"')).toBe(true);
    expect(family.trimEnd().endsWith('sans-serif')).toBe(true);
  });

  it('places a custom serif font at the head of the chain', () => {
    const vs = makeFontSettings({ defaultFont: 'Serif', serifFont: 'My Custom Font' });
    const family = getBaseFontFamily(vs);
    expect(family.trimStart().startsWith('"My Custom Font"')).toBe(true);
  });

  it('includes the CJK font in the resolved chain', () => {
    const vs = makeFontSettings({
      defaultFont: 'Serif',
      serifFont: 'Bitter',
      defaultCJKFont: 'Source Han Serif CN',
    });
    const family = getBaseFontFamily(vs);
    expect(family).toContain('"Source Han Serif CN"');
  });
});

describe('getFontFamilies', () => {
  it('resolves both the serif and sans-serif chains from the font settings', () => {
    const vs = makeFontSettings({ serifFont: 'Bitter', sansSerifFont: 'Roboto' });
    const { serif, sans } = getFontFamilies(vs);
    expect(serif.startsWith('"Bitter"')).toBe(true);
    expect(serif.endsWith(', serif')).toBe(true);
    expect(sans.startsWith('"Roboto"')).toBe(true);
    expect(sans.endsWith(', sans-serif')).toBe(true);
  });
});

describe('fallback fonts', () => {
  it('come after the main and CJK fonts, in their order, and before the built-in fonts', () => {
    const vs = makeFontSettings({
      serifFont: 'Bitter',
      sansSerifFont: 'Roboto',
      defaultCJKFont: 'Plane 0',
      fallbackFonts: ['Plane 3', 'Plane 2'],
    });
    const { serif, sans } = getFontFamilies(vs);
    expect(serif).toMatch(/^"Bitter", "Plane 0", "Plane 3", "Plane 2", "/);
    expect(sans).toMatch(/^"Roboto", "Plane 0", "Plane 3", "Plane 2", "/);
    expect(getBaseFontFamily(vs)).toBe(serif);
  });

  it('change nothing while there are none', () => {
    const { fallbackFonts: _, ...older } = makeFontSettings();
    expect(getFontFamilies(makeFontSettings({ fallbackFonts: [] }))).toEqual(
      getFontFamilies(older as ViewSettings),
    );
  });
});
