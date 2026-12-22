/** `native-ink` is pointer events with the pen's live stroke painted by the app, not the page. */
export type PenBackend = 'boox' | 'native-ink' | 'pointer' | 'none';

export interface CapabilityProbes {
  /** Null outside the Android app, where there is no native pen bridge. */
  queryNative: (() => Promise<{ rawDrawing: boolean; nativeInk?: boolean }>) | null;
  isEink?: boolean;
  hasPointerEvents: boolean;
}

/**
 * The single place that picks a pen backend. BOOX detection lives in the
 * native layer; any probe failure degrades to pointer events.
 */
export const detectPenBackend = async (probes: CapabilityProbes): Promise<PenBackend> => {
  try {
    const native = await probes.queryNative?.();
    if (native?.rawDrawing) return 'boox';
    if (native?.nativeInk && probes.isEink && probes.hasPointerEvents) return 'native-ink';
  } catch {
    // fall through to pointer events
  }
  return probes.hasPointerEvents ? 'pointer' : 'none';
};
