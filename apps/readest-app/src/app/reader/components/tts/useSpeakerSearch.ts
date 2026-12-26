import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { assignVoices, withGenders } from '@/services/tts/assignVoices';
import { getSpeakerAI, getSpeakerAIs } from '@/services/tts/speakerAI';
import { loadSpeakers } from '@/services/tts/speakerStore';
import type { findSpeakers } from '@/services/tts/speakers';
import { TTSUtils } from '@/services/tts/TTSUtils';
import type { TTSCharacter, TTSVoicesGroup } from '@/services/tts/types';
import { useBookDataStore } from '@/store/bookDataStore';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useReaderStore } from '@/store/readerStore';
import { speechLangCode } from '@/utils/lang';
import type { useTTSControl } from '../../hooks/useTTSControl';
import { saveTTSRoles } from './saveTTSRoles';

type Scope = 'chapter' | 'book';

interface SearchAction {
  running: boolean;
  status?: string;
  // Absent while the other one runs.
  onToggle?: () => void;
}

interface AIService {
  id: string;
  name: string;
}

export interface SpeakerSearch extends Record<Scope, SearchAction> {
  service: AIService;
  services: AIService[];
  onChooseService: (id: string) => void;
}

/**
 * Finds who says the quotes that no name next to them tells, in the chapter
 * being read or the whole book, until Read Aloud stops or the book is closed.
 * Who speaks and isn't a character yet is added, and who has no voice gets one.
 */
export const useSpeakerSearch = (
  bookKey: string,
  isActive: boolean,
  section: number | null,
  tts: Pick<
    ReturnType<typeof useTTSControl>,
    'ttsLang' | 'handleListDialogue' | 'handleGetVoices' | 'handleGetVoiceId'
  >,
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

  // Shows the service chosen here at once.
  useCustomDictionaryStore((state) => state.settings.speakerTranslatorId);
  const ai = getSpeakerAI(token);
  // Without Read Aloud, there is nothing to cancel it with.
  const canRun = !!ai && isActive;
  useEffect(() => {
    if (!canRun) runningRef.current?.abort();
  }, [canRun]);
  if (!ai || !appService || section === null) return;

  const getRoles = () => useReaderStore.getState().getViewSettings(bookKey)?.ttsRoles;

  const saveFound = async (
    { genders, speaking }: Awaited<ReturnType<typeof findSpeakers>>,
    groups: TTSVoicesGroup[],
  ) => {
    // The characters as they are now: they can be edited while it runs.
    const roles = getRoles();
    if (!roles) return;
    const lang = speechLangCode(tts.ttsLang);
    // One picked for another engine is only replaced when the reader asks.
    const characters = assignVoices(
      withGenders(roles.characters, genders),
      lang,
      groups,
      [tts.handleGetVoiceId(), TTSUtils.getDefaultVoice(lang)?.voiceId],
      ({ id, voices }) => speaking.has(id) && !voices[lang],
      speaking,
    );
    if (characters === roles.characters) return;
    await saveTTSRoles(envConfig, bookKey, { ...roles, characters });
  };

  const addPeople = async (people: TTSCharacter[]) => {
    const { enabled, characters } = getRoles() ?? { enabled: false, characters: [] };
    await saveTTSRoles(envConfig, bookKey, {
      // The first one turns it on.
      enabled: enabled || !characters.length,
      characters: [...characters, ...people],
    });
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
      const { findSpeakers, isSearched, speakersIn } = await import('@/services/tts/speakers');
      let count = 0;
      for (const [i, each] of sections.entries()) {
        if (scope === 'book') say(`${i} / ${sections.length}`);
        const paragraphs = await tts.handleListDialogue(each);
        if (!paragraphs) return setStatus(undefined);
        signal.throwIfAborted();
        const known = scope === 'book' && (await loadSpeakers(appService, book.hash));
        const getCharacters = () => getRoles()?.characters ?? [];
        const result =
          known && isSearched(paragraphs, getCharacters(), known[each])
            ? { count: 0, genders: new Map(), speaking: speakersIn(paragraphs, known[each]) }
            : await findSpeakers(
                appService,
                book,
                each,
                paragraphs,
                getCharacters,
                ai,
                signal,
                (done, total) => scope === 'chapter' && say(`${done} / ${total}`),
                addPeople,
              );
        const voices = await tts.handleGetVoices(tts.ttsLang, true);
        signal.throwIfAborted();
        count += result.count;
        await saveFound(result, voices);
        signal.throwIfAborted();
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
  return {
    service: ai,
    services: getSpeakerAIs(token),
    onChooseService: (speakerTranslatorId) => {
      const { setContextOptions, saveCustomDictionaries } = useCustomDictionaryStore.getState();
      setContextOptions({ speakerTranslatorId });
      void saveCustomDictionaries(envConfig);
    },
    chapter: actionOf('chapter'),
    book: actionOf('book'),
  };
};
