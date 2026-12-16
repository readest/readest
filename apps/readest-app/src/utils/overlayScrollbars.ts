import { OverlayScrollbars, type InstancePlugin } from 'overlayscrollbars';

/**
 * Where the browser has `ScrollTimeline`, OverlayScrollbars moves each handle
 * with a scroll-driven animation that ends at `calc(-100% + 100cqh)` (`cqw`
 * across). WebKit resolves those container query units against the wrong box
 * (KingSora/OverlayScrollbars#735, WebKit bug 299952), so in Safari and the iOS
 * app the handle runs past the end of its track, and jumps whenever a touch
 * stops the scroll. End the animation at the handle's measured travel instead;
 * OverlayScrollbars reports `updated` whenever the track or handle resizes.
 */
const pinHandleTravel = (handle: HTMLElement, horizontal: boolean) => {
  const track = handle.parentElement;
  if (!track) return;
  const travel = horizontal
    ? track.clientWidth - handle.offsetWidth
    : track.clientHeight - handle.offsetHeight;
  const translate = horizontal ? 'translateX' : 'translateY';
  for (const animation of handle.getAnimations?.() ?? []) {
    const effect = animation.effect as KeyframeEffect | null;
    const frames = effect?.getKeyframes();
    if (!effect || frames?.length !== 2) continue;
    // The first frame is the end in a reversed (RTL) scroll direction.
    const endFirst = !/\(0(px)?\)$/.test(String(frames[0]!['transform']));
    const start = `${translate}(0px)`;
    const end = `${translate}(${Math.max(0, travel)}px)`;
    effect.setKeyframes({ transform: endFirst ? [end, start] : [start, end] });
  }
};

const isAppleWebKit = () =>
  /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg\//.test(navigator.userAgent);

const webKitHandleTravel: InstancePlugin<'webKitHandleTravel'> = {
  webKitHandleTravel: {
    instance: (osInstance, event) => {
      const pin = () => {
        const { scrollbarHorizontal, scrollbarVertical } = osInstance.elements();
        pinHandleTravel(scrollbarHorizontal.handle, true);
        pinHandleTravel(scrollbarVertical.handle, false);
      };
      event({ initialized: pin, updated: pin });
    },
  },
};

if (typeof window !== 'undefined' && 'ScrollTimeline' in window && isAppleWebKit()) {
  OverlayScrollbars.plugin(webKitHandleTravel);
}
