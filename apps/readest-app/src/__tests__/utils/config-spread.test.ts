// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectsColumnSpread } from '@/utils/config';
import type { ViewSettings } from '@/types/book';

afterEach(() => vi.unstubAllGlobals());

const settings = (extra: Partial<ViewSettings>) =>
  ({
    vertical: false,
    scrolled: false,
    maxInlineSize: 720,
    maxColumnCount: 2,
    ...extra,
  }) as ViewSettings;

describe('expectsColumnSpread (#6307)', () => {
  it('mirrors the paginator: two columns once the page is wider than maxInlineSize', () => {
    vi.stubGlobal('window', { innerWidth: 951, innerHeight: 669 });
    // iPhone Duo inner display, landscape, minus its 84pt strip.
    expect(expectsColumnSpread(settings({}), 867)).toBe(true);
    // Cover display: a single column.
    expect(expectsColumnSpread(settings({}), 382)).toBe(false);
  });

  // A desktop window is resized through every width, and just past the maximum
  // two columns got only half of it each (#9593).
  it('needs two thirds of the maximum for each column on desktop', () => {
    vi.stubGlobal('window', { innerWidth: 1200, innerHeight: 800 });
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' });
    expect(expectsColumnSpread(settings({}), 959)).toBe(false);
    expect(expectsColumnSpread(settings({}), 960)).toBe(true);
  });

  it('keeps two columns on a phone in landscape and on a tablet', () => {
    vi.stubGlobal('window', { innerWidth: 852, innerHeight: 393 });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    });
    expect(expectsColumnSpread(settings({}), 852)).toBe(true);
    // iPadOS reports a desktop user agent.
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      maxTouchPoints: 5,
    });
    expect(expectsColumnSpread(settings({}), 852)).toBe(true);
  });

  it('never a spread when capped to one column, scrolled, or vertical', () => {
    vi.stubGlobal('window', { innerWidth: 951, innerHeight: 669 });
    expect(expectsColumnSpread(settings({ maxColumnCount: 1 }), 867)).toBe(false);
    expect(expectsColumnSpread(settings({ scrolled: true }), 867)).toBe(false);
    expect(expectsColumnSpread(settings({ vertical: true }), 867)).toBe(false);
  });
});
