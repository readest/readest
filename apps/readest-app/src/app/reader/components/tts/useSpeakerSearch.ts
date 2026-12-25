import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { saveViewSettings } from '@/helpers/settings';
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
  const { envConfig, appService } = useEnv();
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
    const getRoles = () => useReaderStore.getState().getViewSettings(bookKey)?.ttsRoles;
    const characters = getRoles()?.characters;
    if (!book || !characters) return;
    const controller = new AbortController();
    runningRef.current = controller;
    const say = (text: string) => setStatus({ section, text });
    setRunning(controller);
    setStatus(undefined);
    try {
      const { findSpeakers } = await import('@/services/tts/speakers');
      const { count, genders } = await findSpeakers(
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
      // The characters as they are now: they can be edited while it runs.
      const roles = getRoles();
      if (roles?.characters.some(({ id, gender }) => !gender && genders.has(id))) {
        const known = roles.characters.map((character) => {
          const gender = character.gender ?? genders.get(character.id);
          return gender ? { ...character, gender } : character;
        });
        void saveViewSettings(
          envConfig,
          bookKey,
          'ttsRoles',
          { ...roles, characters: known },
          true,
          false,
        );
      }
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
