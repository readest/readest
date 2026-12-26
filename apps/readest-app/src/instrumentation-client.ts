import { getOSPlatform } from '@/utils/misc';

// OverlayScrollbars moves its scrollbar handles with a ScrollTimeline animation
// when the browser has ScrollTimeline. On iOS and iPadOS that handle jumps when
// a touch stops the scroll and runs past the end of its track (#8805). Without
// it, OverlayScrollbars moves the handle on scroll events, as on iOS 18.
// OverlayScrollbars reads it once when it loads, so hide it here, before any app
// module loads. Nothing else in the app uses it.
const os = getOSPlatform();
if (os === 'ios' || (os === 'macos' && navigator.maxTouchPoints > 1)) {
  delete (window as { ScrollTimeline?: unknown }).ScrollTimeline;
}
