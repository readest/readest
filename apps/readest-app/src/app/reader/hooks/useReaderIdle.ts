import { useEffect, useState } from 'react';
import { useReaderProgressStore } from '@/store/readerProgressStore';
import { eventDispatcher } from '@/utils/event';

const IDLE_AFTER_MS = 15 * 60_000;
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'wheel', 'keydown'];

/**
 * Whether nothing has happened in the reader for 15 minutes: no input, here or
 * on a book's page, and no new reading position.
 */
export const useReaderIdle = (watching: boolean): boolean => {
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    if (!watching) return;
    let timer: ReturnType<typeof setTimeout>;
    const onActivity = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), IDLE_AFTER_MS);
      setIdle(false);
    };
    const onMessage = ({ data }: MessageEvent) => {
      if (typeof data?.type === 'string' && data.type.startsWith('iframe-')) onActivity();
    };
    onActivity();
    for (const type of INPUT_EVENTS) window.addEventListener(type, onActivity, true);
    window.addEventListener('message', onMessage);
    document.addEventListener('visibilitychange', onActivity);
    // A volume key can move only the reading ruler.
    eventDispatcher.on('native-key-down', onActivity);
    const unsubscribe = useReaderProgressStore.subscribe(onActivity);
    return () => {
      clearTimeout(timer);
      for (const type of INPUT_EVENTS) window.removeEventListener(type, onActivity, true);
      window.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onActivity);
      eventDispatcher.off('native-key-down', onActivity);
      unsubscribe();
    };
  }, [watching]);

  return idle;
};
