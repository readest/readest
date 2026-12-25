import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { saveViewSettings } from '@/helpers/settings';
import { useTranslation } from '@/hooks/useTranslation';
import type { Dialogue } from '@/services/tts/roleVoices';
import { getSpeakerAI } from '@/services/tts/speakerAI';
import { loadSectionSpeakers } from '@/services/tts/speakerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';

type Scope = 'chapter' | 'book';

interface SearchAction {
  running: boolean;
  status?: string;
  // Absent while the other one runs.
  onToggle?: () => void;
}

export interface SpeakerSearch extends Record<Scope, SearchAction> {
  service: string;
}

/**
 * Finds who says the quotes that no name next to them tells, in the chapter
 * being read or the whole book, until the book is closed. Without Read Aloud,
 * it can't go on into another chapter.
 */
export const useSpeakerSearch = (
  bookKey: string,
  section: number | null,
  onListDialogue: (section: number) => Promise<Dialogue[] | null>,
): SpeakerSearch | undefined => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { token } = useAuth();
  const [running, setRunning] = useState<{ scope: Scope; controller: AbortController } | null>(
    null,
  );
  // What it found in a chapter is about the one it was asked for.
  const [status, setStatus] = useState<{ scope: Scope; section: number; text: string }>();
  const runningRef = useRef<AbortController | null>(null);
  useEffect(() => () => runningRef.current?.abort(), []);

  const ai = getSpeakerAI(token);
  const hasAI = !!ai;
  useEffect(() => {
    if (!hasAI) runningRef.current?.abort();
  }, [hasAI]);
  if (!ai || !appService || section === null) return;

  const getRoles = () => useReaderStore.getState().getViewSettings(bookKey)?.ttsRoles;

  const saveGenders = (genders: Map<string, 'female' | 'male'>) => {
    // The characters as they are now: they can be edited while it runs.
    const roles = getRoles();
    if (!roles?.characters.some(({ id, gender }) => !gender && genders.has(id))) return;
    const characters = roles.characters.map((character) => {
      const gender = character.gender ?? genders.get(character.id);
      return gender ? { ...character, gender } : character;
    });
    void saveViewSettings(envConfig, bookKey, 'ttsRoles', { ...roles, characters }, true, false);
  };

  const run = async (scope: Scope) => {
    const data = useBookDataStore.getState().getBookData(bookKey);
    const book = data?.book;
    if (!book) return;
    const sections =
      scope === 'chapter' ? [section] : (data.bookDoc?.sections?.map((_, i) => i) ?? []);
    const controller = new AbortController();
    const { signal } = controller;
    const say = (text: string) => setStatus({ scope, section, text });
    runningRef.current = controller;
    setRunning({ scope, controller });
    setStatus(undefined);
    try {
      const { findSpeakers, isSearched } = await import('@/services/tts/speakers');
      let count = 0;
      for (const [i, each] of sections.entries()) {
        if (scope === 'book') say(`${i} / ${sections.length}`);
        const paragraphs = await onListDialogue(each);
        if (!paragraphs) return setStatus(undefined);
        signal.throwIfAborted();
        if (scope === 'book') {
          const { found } = await loadSectionSpeakers(appService, book.hash, each);
          if (isSearched(paragraphs, found)) continue;
        }
        const result = await findSpeakers(
          appService,
          book,
          each,
          paragraphs,
          getRoles()?.characters ?? [],
          ai,
          signal,
          (done, total) => scope === 'chapter' && say(`${done} / ${total}`),
        );
        signal.throwIfAborted();
        count += result.count;
        saveGenders(result.genders);
      }
      say(_('Speakers found: {{number}}', { number: count }));
    } catch (err) {
      // Registered messages are translated.
      if (signal.aborted) setStatus(undefined);
      else say(_(err instanceof Error ? err.message : String(err)));
    } finally {
      setRunning(null);
    }
  };

  const actionOf = (scope: Scope): SearchAction => ({
    running: running?.scope === scope,
    status:
      status?.scope === scope && (scope === 'book' || status.section === section)
        ? status.text
        : undefined,
    onToggle: !running
      ? () => void run(scope)
      : running.scope === scope
        ? () => running.controller.abort()
        : undefined,
  });
  return { service: ai.name, chapter: actionOf('chapter'), book: actionOf('book') };
};
