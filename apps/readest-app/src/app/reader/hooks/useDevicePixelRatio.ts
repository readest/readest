import { useSyncExternalStore } from 'react';

// The glyph grids of 1-bit-safe chrome are only as good as the device pixel
// ratio they were computed from, so the value is subscribed to: after a zoom
// or a move to another display the lines would otherwise sit between device
// rows -- smeared on a 1-bit panel -- until some unrelated render happened to
// re-read them. The query is bound to the LIVE ratio and re-armed inside its
// own handler: a query built from a rendered value would never fire again if
// the ratio moved twice before the subscription started (rapid zoom steps,
// dragging across displays).
const subscribe = (onChange: () => void) => {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  let query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  const listener = () => {
    query.removeEventListener('change', listener);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener('change', listener);
    onChange();
  };
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
};

export const useDevicePixelRatio = (): number =>
  useSyncExternalStore(
    subscribe,
    // Read live: a ratio that changed between the first render and the
    // subscription is caught here, on the very next render.
    () => window.devicePixelRatio || 1,
    () => 1,
  );
