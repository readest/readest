// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { spanAlongScroll } from '@/app/reader/utils/followRange';
import type { FoliateView } from '@/types/view';

const makeView = (opts: {
  scrolled?: boolean;
  sideProp?: 'width' | 'height';
  viewSize?: number;
  dir?: string | null;
  layout?: string;
}) =>
  ({
    renderer: {
      scrolled: opts.scrolled ?? false,
      sideProp: opts.sideProp ?? 'width',
      viewSize: opts.viewSize ?? 2400,
      getAttribute: (name: string) => (name === 'dir' ? (opts.dir ?? null) : null),
    },
    book: {
      rendition: opts.layout ? { layout: opts.layout } : undefined,
    },
  }) as unknown as FoliateView;

describe('spanAlongScroll', () => {
  const identity = { offset: 0, scale: 1 };

  test('mirrors rect.x against viewSize in horizontal RTL paginated mode', () => {
    // 3-page RTL chapter (viewSize = 2400, page width = 800):
    // Page 0 (first page) sits at [1600, 2400] in iframe coords -> [0, 800] from right edge.
    const view = makeView({ scrolled: false, sideProp: 'width', viewSize: 2400, dir: 'rtl' });
    expect(spanAlongScroll(view, { x: 2200, y: 100, width: 50, height: 20 }, identity)).toEqual({
      from: 150,
      to: 200,
    });
    // Page 2 (last page) sits at [0, 800] -> [1600, 2400] from right edge.
    expect(spanAlongScroll(view, { x: 400, y: 100, width: 50, height: 20 }, identity)).toEqual({
      from: 1950,
      to: 2000,
    });
  });

  test('does not mirror in horizontal LTR paginated mode', () => {
    const view = makeView({ scrolled: false, sideProp: 'width', viewSize: 2400, dir: 'ltr' });
    expect(spanAlongScroll(view, { x: 400, y: 100, width: 50, height: 20 }, identity)).toEqual({
      from: 400,
      to: 450,
    });
  });

  test('does not mirror in vertical paginated mode (sideProp === height)', () => {
    for (const dir of ['ltr', 'rtl'] as const) {
      const view = makeView({ scrolled: false, sideProp: 'height', viewSize: 2400, dir });
      expect(spanAlongScroll(view, { x: 400, y: 300, width: 20, height: 60 }, identity)).toEqual({
        from: 300,
        to: 360,
      });
    }
  });

  test('mirrors vertically written text in scrolled mode (sideProp === width)', () => {
    const view = makeView({ scrolled: true, sideProp: 'width', viewSize: 2400, dir: 'rtl' });
    expect(spanAlongScroll(view, { x: 1800, y: 50, width: 40, height: 200 }, identity)).toEqual({
      from: 560,
      to: 600,
    });
  });

  test('does not mirror pre-paginated layout even with dir=rtl', () => {
    const view = makeView({
      scrolled: false,
      sideProp: 'width',
      viewSize: 2400,
      dir: 'rtl',
      layout: 'pre-paginated',
    });
    expect(
      spanAlongScroll(view, { x: 100, y: 50, width: 40, height: 20 }, { offset: 200, scale: 2 }),
    ).toEqual({
      from: 400,
      to: 480,
    });
  });

  test('falls back to unmirrored coordinates when viewSize is zero or non-finite', () => {
    for (const viewSize of [0, -100, Number.POSITIVE_INFINITY, Number.NaN]) {
      const view = makeView({ scrolled: false, sideProp: 'width', viewSize, dir: 'rtl' });
      expect(spanAlongScroll(view, { x: 100, y: 50, width: 40, height: 20 }, identity)).toEqual({
        from: 100,
        to: 140,
      });
    }
  });
});
