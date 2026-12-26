import { useCallback, useEffect, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { syncBookSpeakers } from '@/services/tts/speakerSync';
import { useReaderStore } from '@/store/readerStore';
import { useWindowActiveChanged } from './useWindowActiveChanged';

/**
 * Takes in who speaks in a book with characters, as found or picked on other
 * devices, when it opens and when the reader comes back, and sends what this
 * one knows when a search ends and when they leave. Returns a number that
 * changes when something came in.
 */
export const useSpeakerSync = (bookKey: string, isSearching: boolean): number => {
  const { appService } = useEnv();
  // They may come from another device too, once the book is open.
  const hasCharacters = useReaderStore(
    (s) => !!s.getViewSettings(bookKey)?.ttsRoles?.characters.length,
  );
  const [version, setVersion] = useState(0);
  const sync = useCallback(
    async (pull: boolean) => {
      if (!appService || !hasCharacters) return;
      if (await syncBookSpeakers(appService, bookKey.split('-')[0]!, pull)) {
        setVersion((version) => version + 1);
      }
    },
    [appService, bookKey, hasCharacters],
  );
  useEffect(() => {
    void sync(true);
    return () => void sync(false);
  }, [sync]);
  useEffect(() => {
    if (!isSearching) return;
    return () => void sync(false);
  }, [isSearching, sync]);
  useWindowActiveChanged((isActive) => void sync(isActive));
  return version;
};
