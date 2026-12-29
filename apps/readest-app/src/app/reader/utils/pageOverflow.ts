import type { Renderer } from '@/types/view';

/** The renderers that show a comic panel (see comicPanels). The page behind it, larger
 * than the view, neither pans nor scrolls. */
export const panelRenderers = new WeakSet<object>();

// Whether a fixed-layout page (PDF, CBZ) runs past the viewport vertically, so
// its header and footer, which overlay the page, would cover its content
// (#6596): always in vertical scroll flow, where the pages run on under them,
// and when a zoomed page or horizontal flow pans vertically. A comic panel fills
// the view, so they would cover it as well. Decided by layout,
// never by scroll position: showing the chrome at each page's edges made it
// flash on and off while scrolling, and on iOS every flip ended momentum
// scrolling dead.
export const isPageOverflowing = (renderer: Renderer) =>
  (renderer.scrolled && renderer.getAttribute('scroll-direction') !== 'horizontal') ||
  panelRenderers.has(renderer) ||
  renderer.scrollHeight > renderer.clientHeight + 1;
