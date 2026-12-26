// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { getContextMenuPosition } from '@/app/library/components/BookContextMenuPopup';

describe('getContextMenuPosition', () => {
  const menu = { width: 200, height: 100 };
  const bounds = { left: 8, top: 8, right: 992, bottom: 592 };

  it('opens to the right of the pointer in an LTR UI', () => {
    expect(getContextMenuPosition({ x: 500, y: 100 }, menu, bounds)).toEqual({
      left: 500,
      top: 100,
    });
  });

  it('opens to the left of the pointer in an RTL UI', () => {
    expect(getContextMenuPosition({ x: 500, y: 100 }, menu, bounds, true)).toEqual({
      left: 300,
      top: 100,
    });
  });

  it('flips to the right in an RTL UI when the left side has no room', () => {
    expect(getContextMenuPosition({ x: 100, y: 100 }, menu, bounds, true)).toEqual({
      left: 100,
      top: 100,
    });
  });

  it('flips to the left in an LTR UI when the right side has no room', () => {
    expect(getContextMenuPosition({ x: 900, y: 100 }, menu, bounds)).toEqual({
      left: 700,
      top: 100,
    });
  });
});
