import { getOSPlatform } from '@/utils/misc';
import { setSystemUIVisibility } from '@/utils/bridge';

let launchReadySignaled = false;

export function isLaunchReadySignaled(): boolean {
  return launchReadySignaled;
}

/**
 * Android e-ink: tell MainActivity once the initial route has painted two
 * frames so the native loading dots stop ticking and hand the WebView backdrop
 * back to LaunchTheme (#9400). No-op on every other platform.
 */
export function notifyLaunchReady(): void {
  if (launchReadySignaled || getOSPlatform() !== 'android') return;
  if (typeof setSystemUIVisibility !== 'function') return;
  launchReadySignaled = true;
  const signal = () => {
    void setSystemUIVisibility({ launchReady: true })?.catch(() => {});
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(signal));
  } else {
    signal();
  }
}
