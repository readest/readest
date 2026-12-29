import React, { useEffect, useRef } from 'react';
import { LuBookA } from 'react-icons/lu';

import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useTranslation } from '@/hooks/useTranslation';
import { useBookData } from '@/store/bookDataStore';
import { useDictionaryDockStore } from '@/store/dictionaryDockStore';
import { BUILTIN_PROVIDER_IDS } from '@/services/dictionaries/types';
import { vocabularyLang } from '@/services/vocabulary/entry';
import {
  useDictionaryResults,
  DictionaryResultsHeader,
  DictionaryResultsBody,
  DictionarySearchField,
  type UseDictionaryResultsArgs,
} from '../annotator/DictionaryResultsView';

const DockedLookup: React.FC<{
  lookup: UseDictionaryResultsArgs & { id: number };
  dir: 'ltr' | 'rtl';
}> = ({ lookup, dir }) => {
  const state = useDictionaryResults(lookup);
  // Escape and Android Back close the search field before the Notebook.
  useKeyDownActions({ onCancel: state.goBack, enabled: state.isSearching });
  // Closing the tab cancels an AI answer still on its way, and only finished
  // answers are cached, so the tab forgets the lookup rather than ask the AI
  // again when it comes back (#7971).
  const answering = useRef(false);
  answering.current = !!state.cards[BUILTIN_PROVIDER_IDS.context]?.pending;
  useEffect(
    () => () => {
      if (!answering.current) return;
      useDictionaryDockStore.setState((s) => (s.lookup?.id === lookup.id ? { lookup: null } : s));
    },
    [lookup.id],
  );
  return (
    <>
      <DictionaryResultsHeader
        headerClassName='shrink-0 pt-2'
        currentWord={state.currentWord}
        canGoBack={state.canGoBack}
        goBack={state.goBack}
        isSearching={state.isSearching}
        onStartSearch={state.startSearch}
        onSearch={state.search}
        onSpeak={state.speakWord}
        speaking={state.isSpeaking}
        vocabularyLang={state.vocabularyLang}
        manualVocabularyOccurrence={state.manualVocabularyOccurrence}
        dir={dir}
      />
      <div className='min-h-0 flex-1'>
        <DictionaryResultsBody {...state} keepOpenOnTap dir={dir} />
      </div>
    </>
  );
};

/**
 * The Notebook's Dictionary tab (#7730): the latest lookup, kept beside the
 * book while the reader highlights, annotates or searches. While it is on
 * screen the reader sends new lookups here instead of opening a popup.
 * `dir` is the Notebook panel's: docked UI follows where it docks.
 */
const DictionaryView: React.FC<{ bookKey: string; dir: 'ltr' | 'rtl' }> = ({ bookKey, dir }) => {
  const _ = useTranslation();
  const bookData = useBookData(bookKey);
  const lookup = useDictionaryDockStore((s) => s.lookup);
  const setLookup = useDictionaryDockStore((s) => s.setLookup);
  const setDocked = useDictionaryDockStore((s) => s.setDocked);

  useEffect(() => {
    setDocked(true);
    return () => setDocked(false);
  }, [setDocked]);

  return (
    // The Notebook is `select-none`; definitions are for copying. `text-base`
    // sizes them as in the popup.
    <div className='flex min-h-0 flex-1 select-text flex-col text-base'>
      {lookup ? (
        <DockedLookup key={lookup.id} lookup={lookup} dir={dir} />
      ) : (
        <>
          <div className='shrink-0 px-3 py-2'>
            <DictionarySearchField
              onSearch={(word) =>
                setLookup({
                  word,
                  lang: bookData?.bookDoc?.metadata.language as string | undefined,
                  capture: { lang: vocabularyLang(bookData?.book?.primaryLanguage) },
                })
              }
            />
          </div>
          <div className='flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center'>
            <LuBookA size={32} className='not-eink:opacity-50' />
            <p className='not-eink:opacity-70 text-sm'>
              {_('Look up a word to see its definitions here.')}
            </p>
          </div>
        </>
      )}
    </div>
  );
};

export default DictionaryView;
