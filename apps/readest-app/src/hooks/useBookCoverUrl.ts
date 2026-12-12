import { useCallback, useSyncExternalStore } from 'react';
import { getBookCoverUrl, subscribeBookCover } from '@/services/webBookCovers';

export function useBookCoverUrl(source?: string | null, enabled = true): string | null {
  const subscribe = useCallback(
    (notify: () => void) => subscribeBookCover(enabled ? source : null, notify),
    [enabled, source],
  );
  // A stable snapshot function: a new one each render makes React check the
  // store again after every render of every cover.
  const getSnapshot = useCallback(() => getBookCoverUrl(source), [source]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
