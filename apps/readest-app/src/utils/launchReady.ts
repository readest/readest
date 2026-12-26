import { setSystemUIVisibility } from '@/utils/bridge';

/**
 * An Android e-ink device's launch, until its first screen is up. The native
 * shell marks the page before it loads (lib.rs) and draws loading dots behind
 * it; `launching:` styles (globals.css) let them through.
 */
export const isLaunching = () => document.documentElement.hasAttribute('data-launching');

/** The first screen is up: ends the launch, and the dots once the screen has painted. */
export function notifyLaunchReady(): void {
  if (!isLaunching()) return;
  document.documentElement.removeAttribute('data-launching');
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      setSystemUIVisibility({ launchReady: true }).catch(() => {});
    }),
  );
}
