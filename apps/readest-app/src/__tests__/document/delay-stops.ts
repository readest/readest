/**
 * Fit Page has the browser stop a swipe at the next page. A busy browser learns
 * of that late: here, once the strip has gone past the next page.
 */
export const delayStops = (strip: HTMLElement) => {
  const { style } = strip;
  let from = 0;
  let wanted = '';
  Object.defineProperty(style, 'scrollSnapType', {
    get: () => wanted,
    set: (type: string) => {
      if (type && !wanted) from = strip.scrollTop;
      wanted = type;
      if (!type) style.removeProperty('scroll-snap-type');
    },
  });
  strip.addEventListener('scroll', () => {
    if (Math.abs(strip.scrollTop - from) > strip.clientHeight + 20)
      style.setProperty('scroll-snap-type', wanted);
  });
};
