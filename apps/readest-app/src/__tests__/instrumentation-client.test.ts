// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

// OverlayScrollbars moves a scrollbar handle with a ScrollTimeline animation
// when the browser has ScrollTimeline, and on scroll events otherwise. On iOS
// the animated handle jumps and leaves its track (#8805).
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
// iPadOS reports a desktop user agent; only its touch points tell it apart.
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';

// Next.js runs instrumentation-client before any app module loads.
const runInstrumentation = async (userAgent: string, maxTouchPoints: number) => {
  vi.resetModules();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
  vi.stubGlobal('ScrollTimeline', class {});
  await import('@/instrumentation-client');
  return 'ScrollTimeline' in window;
};

describe('instrumentation-client', () => {
  const animate = Element.prototype.animate;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
    Element.prototype.animate = animate;
  });

  // First: OverlayScrollbars reads ScrollTimeline once, when it loads, and
  // vi.resetModules does not reload it.
  it('moves the scrollbar handle on scroll events on iPad', async () => {
    await runInstrumentation(MAC, 5);
    const handleAnimation = vi.fn((..._args: unknown[]) => ({ cancel: () => {} }));
    Element.prototype.animate = handleAnimation as unknown as typeof Element.prototype.animate;
    const { OverlayScrollbars } = await import('overlayscrollbars');
    const host = document.createElement('div');
    document.body.appendChild(host);
    OverlayScrollbars(host, {}).destroy();
    host.remove();
    expect(handleAnimation.mock.calls.map((args) => args[0])).toEqual([]);
  });

  it('hides ScrollTimeline on iPhone', async () => {
    expect(await runInstrumentation(IPHONE, 5)).toBe(false);
  });

  it('keeps ScrollTimeline on macOS and Android', async () => {
    expect(await runInstrumentation(MAC, 0)).toBe(true);
    expect(await runInstrumentation(ANDROID, 5)).toBe(true);
  });
});
