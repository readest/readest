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

/** A busy browser draws a glide in a few steps: here, 200 ms apart. */
export const slowGlides = (strip: HTMLElement) => {
  let steps = 0;
  const glide = ({ top }: ScrollToOptions) => {
    clearInterval(steps);
    const from = strip.scrollTop;
    let step = 0;
    steps = window.setInterval(() => {
      if (++step === 3) clearInterval(steps);
      strip.scrollTop = from + ((top! - from) * step) / 3;
    }, 200);
  };
  strip.scrollTo = glide as typeof strip.scrollTo;
};
