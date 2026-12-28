// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DictionaryProvider } from '@/services/dictionaries/types';

const h = vi.hoisted(() => ({ recordLookup: vi.fn(), pronounceWord: vi.fn() }));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@/services/tts/wordPronouncer', () => ({
  pronounceWord: h.pronounceWord,
  warmWordAudio: vi.fn(),
  cancelWordPronounce: vi.fn(),
}));
vi.mock('@/store/vocabularyStore', () => {
  const state = { recordLookup: h.recordLookup, isMarked: () => false, entries: {} };
  return {
    useVocabularyStore: Object.assign((select?: (s: typeof state) => unknown) => select?.(state), {
      getState: () => state,
    }),
  };
});
vi.mock('@/services/dictionaries/registry', () => ({
  getEnabledProviders: (): DictionaryProvider[] => [
    {
      id: 'test:one-word',
      kind: 'builtin',
      label: 'One Word',
      lookup: async (word, { container }) => {
        if (word !== 'abandon') return { ok: false, reason: 'empty' };
        container.append('to give up');
        return { ok: true, headword: word };
      },
    },
  ],
}));

import {
  DictionaryResultsBody,
  useDictionaryResults,
} from '@/app/reader/components/annotator/DictionaryResultsView';

const word = 'aban\u00ADdon';
const occurrence = { sentence: `They had to ${word} ship.`, at: 1, bookHash: 'b1', cfi: 'c1' };
const capture = { lang: 'en', occurrence };

const Results = () => {
  const state = useDictionaryResults({ word, lang: 'en', capture });
  return (
    <>
      <button onClick={state.speakWord}>Speak</button>
      <a href={state.resolveWebSearchUrl('web:builtin:google')}>Google</a>
      <DictionaryResultsBody {...state} />
    </>
  );
};

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

// Calibre can put a soft hyphen, an invisible line-break hint, into most words of a book.
describe('looking up a word with a soft hyphen in it', () => {
  it('finds, pronounces and searches the web for the word without it', async () => {
    render(<Results />);

    expect(await screen.findByText('to give up')).toBeTruthy();
    expect(screen.getByText('Google').getAttribute('href')).toContain('abandon');
    fireEvent.click(screen.getByText('Speak'));
    expect(h.pronounceWord.mock.calls[0]![0]).toBe('abandon');
  });

  it('saves the word as it is in its sentence, which has to match', () => {
    render(<Results />);

    expect(h.recordLookup).toHaveBeenCalledWith({ word, lang: 'en', occurrence });
  });
});
