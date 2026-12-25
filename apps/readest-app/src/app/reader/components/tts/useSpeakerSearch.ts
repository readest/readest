import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { Dialogue } from '@/services/tts/roleVoices';
import { getSpeakerAI } from '@/services/tts/speakerAI';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';

export interface SpeakerSearch {
  service: string;
  running: boolean;
  status?: string;
  onToggle: () => void;
}

/**
 * Finds who says the quotes of the chapter being read that no name next to
 * them tells, until the book is closed.
 */
export const useSpeakerSearch = (
  bookKey: string,
  section: number | null,
  onListDialogue: (section: number) => Promise<Dialogue[]>,
): SpeakerSearch | undefined => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { token } = useAuth();
  const [running, setRunning] = useState<AbortController | null>(null);
  // What it found is about the chapter it was asked for.
  const [status, setStatus] = useState<{ section: number; text: string }>();
  const runningRef = useRef<AbortController | null>(null);
  useEffect(() => () => runningRef.current?.abort(), []);

  const ai = getSpeakerAI(token);
  const hasAI = !!ai;
  useEffect(() => {
    if (!hasAI) runningRef.current?.abort();
  }, [hasAI]);
  if (!ai || !appService || section === null) return;

  const run = async () => {
    const book = useBookDataStore.getState().getBookData(bookKey)?.book;
    const characters = useReaderStore.getState().getViewSettings(bookKey)?.ttsRoles?.characters;
    if (!book || !characters) return;
    const controller = new AbortController();
    runningRef.current = controller;
    const say = (text: string) => setStatus({ section, text });
    setRunning(controller);
    setStatus(undefined);
    try {
      const { findSpeakers } = await import('@/services/tts/speakers');
      const count = await findSpeakers(
        appService,
        book,
        section,
        await onListDialogue(section),
        characters,
        ai,
        controller.signal,
        (done, total) => say(`${done} / ${total}`),
      );
      controller.signal.throwIfAborted();
      say(_('Speakers found: {{number}}', { number: count }));
    } catch (err) {
      // Registered messages are translated.
      if (controller.signal.aborted) setStatus(undefined);
      else say(_(err instanceof Error ? err.message : String(err)));
    } finally {
      setRunning(null);
    }
  };
  return {
    service: ai.name,
    running: !!running,
    status: status?.section === section ? status.text : undefined,
    onToggle: () => (running ? running.abort() : void run()),
  };
};
