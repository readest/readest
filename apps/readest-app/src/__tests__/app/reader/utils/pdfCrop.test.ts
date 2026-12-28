// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { clampInsets, cropKey, insetsForPage, toCrop } from '@/app/reader/utils/pdfCrop';
import type { PDFCrop } from '@/types/book';

const crop: PDFCrop = {
  enabled: true,
  top: 0.1,
  right: 0.05,
  bottom: 0.2,
  left: 0.15,
  mirror: false,
};

describe('insetsForPage (#4021)', () => {
  it('keeps the same area on every page without mirroring', () => {
    expect(insetsForPage(crop, 0)).toEqual({ top: 0.1, right: 0.05, bottom: 0.2, left: 0.15 });
    expect(insetsForPage(crop, 1)).toEqual({ top: 0.1, right: 0.05, bottom: 0.2, left: 0.15 });
  });

  it('mirrors left and right on pages at an odd index', () => {
    const mirrored = { ...crop, mirror: true };
    expect(insetsForPage(mirrored, 2)).toEqual({ top: 0.1, right: 0.05, bottom: 0.2, left: 0.15 });
    expect(insetsForPage(mirrored, 3)).toEqual({ top: 0.1, right: 0.15, bottom: 0.2, left: 0.05 });
  });

  it('turns what is seen on a page back into what is stored', () => {
    const mirrored = { ...crop, mirror: true };
    const seen = insetsForPage(mirrored, 5);
    expect(insetsForPage({ ...mirrored, ...seen }, 5)).toEqual(insetsForPage(crop, 0));
  });
});

describe('clampInsets (#4021)', () => {
  it('keeps every inset between 0 and 1', () => {
    expect(clampInsets({ top: -0.2, right: 0.1, bottom: 0.1, left: Number.NaN })).toEqual({
      top: 0,
      right: 0.1,
      bottom: 0.1,
      left: 0,
    });
  });

  it('keeps at least a quarter of the page in each direction', () => {
    const { top, bottom, left, right } = clampInsets({
      top: 0.6,
      bottom: 0.4,
      left: 0.5,
      right: 0.5,
    });
    expect(1 - top - bottom).toBeCloseTo(0.25);
    expect(1 - left - right).toBeCloseTo(0.25);
    // In proportion to what was asked for.
    expect(top / bottom).toBeCloseTo(1.5);
    expect(left).toBeCloseTo(right);
  });
});

describe('toCrop (#4021)', () => {
  it('turns fractions into the part of the page to show, in points', () => {
    const { left, top, width, height } = toCrop(600, 800, {
      top: 0.1,
      right: 0.05,
      bottom: 0.2,
      left: 0.15,
    });
    expect([left, top, width, height].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([
      90, 80, 480, 560,
    ]);
  });
});

describe('cropKey (#4021)', () => {
  it('is empty while the crop is off, so the viewer is not reopened for it', () => {
    expect(cropKey({ ...crop, enabled: false })).toBe('');
  });

  it('changes with the area and with mirroring', () => {
    const key = cropKey(crop);
    expect(key).not.toBe('');
    expect(cropKey({ ...crop, top: 0.11 })).not.toBe(key);
    expect(cropKey({ ...crop, top: 0.10004 })).not.toBe(key);
    expect(cropKey({ ...crop, mirror: true })).not.toBe(key);
  });
});
