import React, { useEffect, useRef, useState } from 'react';
import { MdArrowBack } from 'react-icons/md';
import { LuBookA, LuTrash2 } from 'react-icons/lu';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';

import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import { useVocabularyStore } from '@/store/vocabularyStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { getEnabledProviders } from '@/services/dictionaries/registry';
import { canAskAIForHint, hintFromAI, hintFromDictionary } from '@/services/vocabulary/hintSources';
import { VocabularyChips } from '@/app/reader/components/annotator/DictionaryResultsView';
import DictionarySheet from '@/app/reader/components/annotator/DictionarySheet';
import type { VocabularyEntry } from '@/services/vocabulary/types';
import { eventDispatcher } from '@/utils/event';
import { navigateToReader } from '@/utils/nav';
import { getLocale } from '@/utils/misc';
import { groupMembers, groupParent, withGroupHint } from '@/services/vocabulary/groups';
import WordGroupPicker from './WordGroupPicker';
import SourceLine from './SourceLine';

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The sentence with every case-insensitive match of the word in bold. */
const Highlighted: React.FC<{ sentence: string; word: string }> = ({ sentence, word }) => {
  if (!word.trim()) return <>{sentence}</>;
  const parts = sentence.split(new RegExp(`(${escapeRegExp(word)})`, 'giu'));
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? <b key={i}>{part}</b> : <React.Fragment key={i}>{part}</React.Fragment>,
      )}
    </>
  );
};

type DictionariesLoad = React.RefObject<Promise<boolean> | null>;

const HintEditor: React.FC<{
  entry: VocabularyEntry;
  dictionariesLoad: DictionariesLoad;
  onDone: () => void;
}> = ({ entry, dictionariesLoad, onDone }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [value, setValue] = useState(entry.hint ?? '');
  const [busy, setBusy] = useState<'dictionary' | 'ai' | null>(null);
  const [aiAllowed, setAiAllowed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true;
    void canAskAIForHint().then((ok) => alive && setAiAllowed(ok));
    return () => {
      alive = false;
      abortRef.current?.abort();
    };
  }, []);

  const fill = async (source: 'dictionary' | 'ai') => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(source);
    try {
      let hint = '';
      if (source === 'dictionary') {
        // Opened from the library, the dictionaries may still be loading.
        await dictionariesLoad.current;
        const { settings, dictionaries } = useCustomDictionaryStore.getState();
        const providers = getEnabledProviders({
          settings,
          dictionaries,
          fs: appService ?? undefined,
        });
        hint = await hintFromDictionary(entry.word, entry.lang, providers, controller.signal);
      } else {
        const viewSettings = useSettingsStore.getState().settings.globalViewSettings;
        const target = viewSettings?.wordLensHintLang || getLocale();
        hint = await hintFromAI(
          entry.word,
          entry.occurrences[0],
          entry.lang,
          target,
          controller.signal,
        );
      }
      if (!controller.signal.aborted && hint) setValue(hint);
    } catch (err) {
      console.warn('[vocabulary] hint lookup failed', err);
    } finally {
      if (!controller.signal.aborted) setBusy(null);
    }
  };

  const save = () => {
    useVocabularyStore.getState().setHint(entry.id, value);
    onDone();
  };

  return (
    <div className='flex flex-col gap-2'>
      <input
        aria-label={_('Hint')}
        value={value}
        maxLength={80}
        onChange={(e) => setValue(e.target.value)}
        // Capture phase: Dialog stops every keydown at its own node.
        onKeyDownCapture={(e) => {
          // keyCode 229: WebKit's Enter that confirms an IME composition.
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) save();
        }}
        placeholder={_('Short hint shown above the word')}
        className='eink-bordered input input-sm border-base-content/20 w-full'
      />
      <div className='flex flex-wrap gap-2'>
        <button
          type='button'
          className='btn btn-ghost btn-xs eink-bordered'
          disabled={!!busy}
          onClick={() => void fill('dictionary')}
        >
          {busy === 'dictionary' ? _('Looking up…') : _('From Dictionary')}
        </button>
        {aiAllowed && (
          <button
            type='button'
            className='btn btn-ghost btn-xs eink-bordered'
            disabled={!!busy}
            onClick={() => void fill('ai')}
          >
            {busy === 'ai' ? _('Asking…') : _('Ask AI')}
          </button>
        )}
        <div className='flex-1' />
        <button type='button' className='btn btn-ghost btn-xs' onClick={onDone}>
          {_('Cancel')}
        </button>
        <button type='button' className='btn btn-contrast btn-xs' onClick={save}>
          {_('Save')}
        </button>
      </div>
    </div>
  );
};

interface VocabularyDetailProps {
  entry: VocabularyEntry;
  dictionariesLoad: DictionariesLoad;
  deleteButtonRef: React.Ref<HTMLButtonElement>;
  onDeleted: () => void;
  onBack: () => void;
  onOpenBook?: () => void;
}

const VocabularyDetail: React.FC<VocabularyDetailProps> = ({
  entry,
  dictionariesLoad,
  deleteButtonRef,
  onDeleted,
  onBack,
  onOpenBook,
}) => {
  const _ = useTranslation();
  const router = useRouter();
  const library = useLibraryStore((s) => s.library);
  const [editing, setEditing] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);

  const entries = useVocabularyStore((s) => s.entries);
  const members = groupMembers(entries, entry).map((e) => withGroupHint(entries, e));
  const parent = groupParent(entries, entry);
  const child = parent.id !== entry.id;
  const [action, setAction] = useState<'join' | 'ungroup' | 'delete'>();
  const leave = (kind: 'ungroup' | 'delete', successor?: string) => {
    if (!child && members.length > 2 && !successor) {
      setAction(kind);
      return;
    }
    const store = useVocabularyStore.getState();
    if (kind === 'delete') {
      store.remove(entry.id, successor);
      onDeleted();
    } else store.ungroup(entry.id, successor);
    setAction(undefined);
  };

  useEffect(() => {
    setEditing(false);
    setAction(undefined);
  }, [entry.id, entry.group?.parent]);

  const inLibrary = (hash?: string) =>
    !!hash && library.some((b) => b.hash === hash && !b.deletedAt);
  const openInBook = (hash: string, cfi: string) => {
    onOpenBook?.();
    // A mounted reader doesn't re-init on router.push, so switch the book in place.
    if (window.location.pathname.startsWith('/reader')) {
      eventDispatcher.dispatch('open-book-in-reader', { bookHash: hash, cfi });
      return;
    }
    navigateToReader(router, [hash], `cfi=${encodeURIComponent(cfi)}`);
  };

  return (
    <section
      aria-label={entry.word}
      // The review keys wait until the hint is saved or the group picked.
      data-editing={editing || !!action}
      className='flex min-h-0 flex-1 flex-col overflow-y-auto p-4'
    >
      <div className='-ms-3 -me-3 flex items-center gap-1'>
        <button
          type='button'
          aria-label={_('Back')}
          onClick={onBack}
          className='btn btn-ghost btn-circle h-11 min-h-11 w-11 shrink-0 p-0 sm:hidden'
        >
          <MdArrowBack size={20} className='rtl:-scale-x-100' />
        </button>
        <h2 dir='auto' className='min-w-0 flex-1 text-xl font-bold break-words sm:ps-3'>
          {entry.word}
        </h2>
        <button
          type='button'
          aria-label={_('Look up')}
          title={_('Look up')}
          onClick={() => setLookingUp(true)}
          className='btn btn-ghost btn-circle h-11 min-h-11 w-11 shrink-0 p-0'
        >
          <LuBookA size={20} />
        </button>
        <button
          type='button'
          ref={deleteButtonRef}
          aria-label={_('Delete')}
          title={_('Delete')}
          // The next word opens here, and a double-click would delete it too.
          onClick={(e) => e.detail < 2 && leave('delete')}
          className='btn btn-ghost btn-circle h-11 min-h-11 w-11 shrink-0 p-0'
        >
          <LuTrash2 size={19} className='not-eink:text-error' />
        </button>
      </div>

      <div className='mt-2'>
        {editing && !child ? (
          <HintEditor
            entry={entry}
            dictionariesLoad={dictionariesLoad}
            onDone={() => setEditing(false)}
          />
        ) : (
          <div className='flex items-center gap-2'>
            <span className={clsx('text-sm', !entry.hint && 'not-eink:opacity-60')}>
              {entry.hint || _('No hint saved')}
            </span>
            {!child && !action && (
              <button
                type='button'
                className='btn btn-ghost btn-xs eink-bordered'
                onClick={() => setEditing(true)}
              >
                {_('Edit Hint')}
              </button>
            )}
          </div>
        )}
      </div>

      <div className='mt-3 flex justify-start'>
        <VocabularyChips word={entry.word} lang={entry.lang} />
      </div>

      {action ? (
        <WordGroupPicker
          key={action}
          word={entry}
          leaving={action !== 'join'}
          choices={
            action === 'join'
              ? Object.values(entries).filter(
                  (e) =>
                    !e.deletedAt &&
                    e.lang === entry.lang &&
                    e.id !== entry.id &&
                    groupParent(entries, e).id === e.id,
                )
              : members.filter((e) => e.id !== entry.id)
          }
          onCancel={() => setAction(undefined)}
          onChoose={(id) => {
            if (action === 'join') useVocabularyStore.getState().groupWith(entry.id, id);
            else leave(action, id);
          }}
        />
      ) : (
        !editing && (
          <div className='mt-2 flex flex-wrap items-center gap-2 text-sm'>
            {members.length > 1 ? (
              <>
                <span className='min-w-0 break-words'>
                  {child
                    ? _('Inherited from {{word}}', { word: parent.word })
                    : _('Variants: {{number}}', { number: members.length - 1 })}
                </span>
                {child && (
                  <button
                    type='button'
                    className='btn btn-ghost btn-sm eink-bordered min-h-11'
                    onClick={() => useVocabularyStore.getState().promote(entry.id)}
                  >
                    {_('Make parent')}
                  </button>
                )}
                <button
                  type='button'
                  className='btn btn-ghost btn-sm eink-bordered min-h-11'
                  onClick={() => leave('ungroup')}
                >
                  {_('Ungroup')}
                </button>
                {!child && members.some((e) => e.state !== 'mastered') && (
                  <button
                    type='button'
                    className='btn btn-ghost btn-sm eink-bordered not-eink:px-0 min-h-11'
                    onClick={() =>
                      useVocabularyStore.getState().setState(
                        members.map((e) => e.id),
                        'mastered',
                      )
                    }
                  >
                    {_('Mark group as Mastered')}
                  </button>
                )}
              </>
            ) : (
              <button
                type='button'
                className='btn btn-ghost btn-sm eink-bordered min-h-11'
                onClick={() => setAction('join')}
              >
                {_('Group with…')}
              </button>
            )}
          </div>
        )
      )}

      <h3 className='not-eink:opacity-60 mt-4 mb-2 text-xs font-medium tracking-wide uppercase'>
        {_('Sentences')}
      </h3>
      {entry.occurrences.length === 0 ? (
        <p className='not-eink:opacity-60 text-sm'>{_('No sentences saved')}</p>
      ) : (
        <ul className='flex flex-col gap-2'>
          {entry.occurrences.map((o) => (
            <li
              key={`${o.bookHash}|${o.cfi}|${o.at}`}
              className='eink-bordered bg-base-200/50 rounded-lg p-3 text-sm'
            >
              <p dir='auto'>
                <Highlighted sentence={o.sentence} word={entry.word} />
              </p>
              <div className='mt-1 flex items-center gap-2 text-xs'>
                <SourceLine bookTitle={o.bookTitle} at={o.at} className='min-w-0 flex-1' />
                {o.cfi && o.bookHash && inLibrary(o.bookHash) && (
                  <button
                    type='button'
                    className='btn btn-ghost btn-xs'
                    onClick={() => openInBook(o.bookHash!, o.cfi!)}
                  >
                    {_('Open in book')}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {lookingUp && (
        <DictionarySheet
          word={entry.word}
          lang={entry.lang === 'und' ? undefined : entry.lang}
          capture={{ lang: entry.lang }}
          onDismiss={() => setLookingUp(false)}
        />
      )}
    </section>
  );
};

export default VocabularyDetail;
