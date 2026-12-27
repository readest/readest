// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { DictionaryProvider } from '@/services/dictionaries/types';

const h = vi.hoisted(() => ({ recordLookup: vi.fn() }));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@/services/tts/wordPronouncer', () => ({
  pronounceWord: vi.fn(),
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

const occurrence = { sentence: 'They had to abandon ship.', at: 1, bookHash: 'b1', cfi: 'c1' };
const capture = { lang: 'en', occurrence };

const Results = ({ word }: { word: string }) => {
  const state = useDictionaryResults({ word, lang: 'en', capture });
  return (
    <>
      <h1>{state.currentWord}</h1>
      <DictionaryResultsBody {...state} />
    </>
  );
};

afterEach(cleanup);

// Calibre can put a soft hyphen, an invisible line-break hint, into most words of a book.
describe('looking up a word with a soft hyphen in it', () => {
  it('finds, shows and saves the word without it', async () => {
    render(<Results word={'aban\u00ADdon'} />);

    expect(await screen.findByText('to give up')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('abandon');
    expect(h.recordLookup).toHaveBeenCalledWith({ word: 'abandon', lang: 'en', occurrence });
  });
});
