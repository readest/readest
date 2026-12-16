import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// OverlayScrollbars drives its handles with a ScrollTimeline animation whose
// end keyframe is `calc(-100% + 100cqh)`. WebKit resolves those container
// query units against the wrong box, so on iOS the handle runs past the end of
// its track and jumps when a touch stops the scroll. jsdom has neither
// ScrollTimeline nor Web Animations, so record what OverlayScrollbars asks for.

type Keyframes = Keyframe[] | PropertyIndexedKeyframes;
type FakeAnimation = { keyframes: Keyframes; effect: KeyframeEffect; cancel: () => void };

const toFrames = (keyframes: Keyframes): ComputedKeyframe[] => {
  if (Array.isArray(keyframes)) return keyframes as ComputedKeyframe[];
  const transform = (keyframes['transform'] ?? []) as string[];
  return transform.map((value, i) => ({
    offset: i / (transform.length - 1),
    computedOffset: i / (transform.length - 1),
    composite: 'auto',
    easing: 'linear',
    transform: value,
  }));
};

const IPAD_WKWEBVIEW =
  'Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const ANDROID_WEBVIEW =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';

const TRACK = 400;
const HANDLE = 100;

const setUp = async (userAgent: string) => {
  vi.resetModules();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  vi.stubGlobal(
    'ScrollTimeline',
    class {
      constructor(public options: unknown) {}
    },
  );
  const animations = new WeakMap<Element, FakeAnimation[]>();
  Element.prototype.animate = function (this: Element, keyframes: Keyframes | null) {
    const animation: FakeAnimation = {
      keyframes: keyframes ?? [],
      effect: {
        getKeyframes: () => toFrames(animation.keyframes),
        setKeyframes: (next: Keyframes | null) => {
          animation.keyframes = next ?? [];
        },
      } as unknown as KeyframeEffect,
      cancel: () => {},
    };
    animations.set(this, [...(animations.get(this) ?? []), animation]);
    return animation as unknown as Animation;
  };
  Element.prototype.getAnimations = function (this: Element) {
    return (animations.get(this) ?? []) as unknown as Animation[];
  };
  const size = (el: HTMLElement, horizontal: boolean) => {
    const vertical = !!el.closest('.os-scrollbar-vertical');
    if (vertical === horizontal) return 0;
    if (el.classList.contains('os-scrollbar-track')) return TRACK;
    if (el.classList.contains('os-scrollbar-handle')) return HANDLE;
    return 0;
  };
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return size(this, false);
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return size(this, false);
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return size(this, true);
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return size(this, true);
    },
  });

  // What the app does once at startup, before any scroller exists.
  await import('@/utils/overlayScrollbars');
  const { OverlayScrollbars } = await import('overlayscrollbars');
  const host = document.createElement('div');
  host.innerHTML = '<div style="height: 2000px"></div>';
  document.body.appendChild(host);
  const instance = OverlayScrollbars(host, {});
  const handleTransforms = (axis: 'scrollbarVertical' | 'scrollbarHorizontal') =>
    instance
      .elements()
      [axis].handle.getAnimations()
      .flatMap((animation) =>
        ((animation.effect as KeyframeEffect).getKeyframes() as ComputedKeyframe[]).map((frame) =>
          String(frame['transform']),
        ),
      );
  return { instance, handleTransforms };
};

describe('OverlayScrollbars handle travel on WebKit', () => {
  const descriptors = ['clientHeight', 'offsetHeight', 'clientWidth', 'offsetWidth'].map(
    (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
  );
  const animate = Element.prototype.animate;
  const getAnimations = Element.prototype.getAnimations;

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    }
    Element.prototype.animate = animate;
    Element.prototype.getAnimations = getAnimations;
  });

  // First: OverlayScrollbars keeps registered plugins for the whole file, and
  // vi.resetModules does not reload it.
  it('leaves the handle animation alone outside WebKit', async () => {
    const { instance, handleTransforms } = await setUp(ANDROID_WEBVIEW);
    expect(handleTransforms('scrollbarVertical').join(' ')).toMatch(/100cqh/);
    instance.destroy();
  });

  it('ends the vertical handle at the end of its track, without container query units', async () => {
    const { instance, handleTransforms } = await setUp(IPAD_WKWEBVIEW);
    const transforms = handleTransforms('scrollbarVertical');
    expect(transforms.join(' ')).not.toMatch(/cq[hw]/);
    expect(transforms.at(-1)).toBe(`translateY(${TRACK - HANDLE}px)`);
    instance.destroy();
  });

  it('ends the horizontal handle at the end of its track, without container query units', async () => {
    const { instance, handleTransforms } = await setUp(IPAD_WKWEBVIEW);
    const transforms = handleTransforms('scrollbarHorizontal');
    expect(transforms.join(' ')).not.toMatch(/cq[hw]/);
    expect(transforms.at(-1)).toBe(`translateX(${TRACK - HANDLE}px)`);
    instance.destroy();
  });

  it('keeps the reversed order of an RTL horizontal handle', async () => {
    const { instance, handleTransforms } = await setUp(IPAD_WKWEBVIEW);
    // jsdom cannot report RTL scroll coordinates, so give the handle the
    // reversed keyframes OverlayScrollbars animates in an RTL scroller.
    const [animation] = instance.elements().scrollbarHorizontal.handle.getAnimations();
    (animation!.effect as KeyframeEffect).setKeyframes({
      transform: ['translateX(calc(-100% + 100cqw))', 'translateX(0)'],
    });
    expect(instance.update(true)).toBe(true);
    expect(handleTransforms('scrollbarHorizontal')).toEqual([
      `translateX(${TRACK - HANDLE}px)`,
      'translateX(0px)',
    ]);
    instance.destroy();
  });
});
