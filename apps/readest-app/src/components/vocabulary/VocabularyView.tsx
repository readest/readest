import React, { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { MdArrowDropDown, MdSearch, MdSort } from 'react-icons/md';
import { IoMdCloseCircle } from 'react-icons/io';
import {
  PiArrowsClockwise,
  PiBookOpenText,
  PiBooks,
  PiCards,
  PiCardsThree,
  PiDotsThreeVertical,
  PiDownloadSimple,
  PiExport,
  PiFileCsv,
  PiSpeakerHigh,
} from 'react-icons/pi';
import type { IconType } from 'react-icons';

import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useVocabularyStore } from '@/store/vocabularyStore';
import { ankiProfileOf } from '@/services/vocabulary/anki';
import {
  filterEntries,
  lastSeen,
  listBookGroups,
  listBooks,
  listLanguages,
  type VocabularySort,
} from '@/services/vocabulary/filter';
import { toAnkiText, toCsv } from '@/services/vocabulary/export';
import type { VocabularyEntry, VocabularyState } from '@/services/vocabulary/types';
import { eventDispatcher } from '@/utils/event';
import { getLanguageName } from '@/utils/lang';
import { getLocale } from '@/utils/misc';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import AnkiAudioPanel from './AnkiAudioPanel';
import AnkiEntryPanel from './AnkiEntryPanel';
import AnkiImportPanel from './AnkiImportPanel';
import AnkiProfilesPanel from './AnkiProfilesPanel';
import SourceLine from './SourceLine';
import VocabularyDetail from './VocabularyDetail';
import { useAnkiLink } from './useAnkiLink';

// The Profile chip's value for words on Readest's own cards.
const READEST_CARDS = 'readest';

// The picker lines up with a chip's edge; a half-hidden chip at the end of the
// row would open a half-hidden picker.
const revealChip = (chip: Element | null) =>
  chip?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

const languageLabel = (code: string): string => {
  try {
    return new Intl.DisplayNames([getLocale()], { type: 'language' }).of(code) ?? code;
  } catch {
    return getLanguageName(code);
  }
};

interface FilterChipProps {
  icon: IconType;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The first option, with an empty value, turns the filter off. */
  options: { value: string; label: string }[];
}

const FilterChip: React.FC<FilterChipProps> = ({ icon: Icon, label, value, onChange, options }) => (
  <div
    onPointerDown={(e) => revealChip(e.currentTarget)}
    className={clsx(
      '[anchor-name:--settings-select] [anchor-scope:--settings-select]',
      'relative flex h-8 max-w-52 shrink-0 items-center rounded-full',
      'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-base-content/15 eink:has-[:focus-visible]:ring-base-content',
      value ? 'btn-contrast' : 'eink-bordered bg-base-200',
    )}
  >
    <Icon aria-hidden='true' className='pointer-events-none absolute start-3 h-4 w-4' />
    <select
      aria-label={label}
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
        // The chip widens to the chosen label; keep all of it in view.
        const chip = e.currentTarget.parentElement;
        requestAnimationFrame(() => revealChip(chip));
      }}
      className='select h-8 min-h-8 min-w-0 cursor-pointer truncate rounded-full border-0! bg-transparent! bg-none! ps-8! pe-7! text-sm text-inherit shadow-none! outline-hidden!'
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
    <MdArrowDropDown
      aria-hidden='true'
      className='pointer-events-none absolute end-1.5 h-5 w-5 opacity-60'
    />
  </div>
);

interface VocabularyViewProps {
  /** Called before leaving for the reader (Open in book), to close the window. */
  onOpenBook?: () => void;
}

const VocabularyView: React.FC<VocabularyViewProps> = ({ onOpenBook }) => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const entries = useVocabularyStore((s) => s.entries);
  const [state, setState] = useState<VocabularyState | undefined>();
  const [bookGroup, setBookGroup] = useState<ReturnType<typeof listBookGroups>[number]>();
  const [lang, setLang] = useState('');
  const [profileId, setProfileId] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<VocabularySort>('recent');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const anki = useAnkiLink();
  const ankiProfiles = useSettingsStore((s) => s.settings.ankiProfiles);
  // Profiles shape Sync's cards, so the filter shows only where Sync runs.
  const profiles = anki.available ? (ankiProfiles?.profiles ?? []) : [];

  // Opened from the library, no book has loaded the dictionaries yet.
  const dictionariesLoad = useRef<Promise<boolean>>(null);
  useEffect(() => {
    dictionariesLoad.current = useCustomDictionaryStore
      .getState()
      .loadCustomDictionaries(envConfig);
  }, [envConfig]);

  const all = useMemo(() => Object.values(entries), [entries]);
  const books = useMemo(() => listBooks(all), [all]);
  const bookGroups = useMemo(() => listBookGroups(books), [books]);
  // A lookup can fill in an edition's author and move it into a named group.
  // Carry the selected edition into that group instead of clearing the filter.
  const selectedBookGroup = bookGroup
    ? (bookGroups.find((group) => group.id === bookGroup.id) ??
      bookGroups.find((group) => [...bookGroup.hashes].some((hash) => group.hashes.has(hash))))
    : undefined;
  if (bookGroup !== selectedBookGroup) setBookGroup(selectedBookGroup);
  const languages = useMemo(
    () =>
      listLanguages(all)
        .map((code) => ({
          value: code,
          label: code === 'und' ? _('Unknown') : languageLabel(code),
          count: all.filter((e) => !e.deletedAt && e.lang === code).length,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [all, _],
  );
  // Deleting a language's last word drops it from the list, and the filter with
  // it; the language coming back later doesn't turn the filter on again.
  if (lang && !languages.some((l) => l.value === lang)) setLang('');
  // A profile deleted here or on another device takes its filter with it, and
  // all of them go when AnkiDroid does.
  const profileShown =
    profileId === READEST_CARDS ? profiles.length > 0 : profiles.some((p) => p.id === profileId);
  if (profileId && !profileShown) setProfileId('');
  const byBook = useMemo(
    () =>
      filterEntries(
        all,
        { bookHashes: selectedBookGroup?.hashes, lang: lang || undefined, query },
        sort,
      ),
    [all, selectedBookGroup, lang, query, sort],
  );
  const byProfile = useMemo(
    () =>
      profileId
        ? byBook.filter((e) => (ankiProfileOf(e, ankiProfiles)?.id ?? READEST_CARDS) === profileId)
        : byBook,
    [byBook, profileId, ankiProfiles],
  );
  const shown = useMemo(
    () => (state ? byProfile.filter((e) => e.state === state) : byProfile),
    [byProfile, state],
  );
  const selected = selectedId ? entries[selectedId] : undefined;
  const detail = selected && !selected.deletedAt ? selected : undefined;

  const stateFilters: { state?: VocabularyState; label: string }[] = [
    { label: _('All') },
    { state: 'none', label: _('Looked Up') },
    { state: 'learning', label: _('Learning') },
    { state: 'mastered', label: _('Mastered') },
  ];
  const sortOptions: { value: VocabularySort; label: string }[] = [
    { value: 'recent', label: _('Last Looked Up') },
    { value: 'occurrences', label: _('Most Saved Sentences') },
    { value: 'newest', label: _('Newest Added') },
    { value: 'oldest', label: _('Oldest Added') },
    { value: 'az', label: _('Alphabetical A-Z') },
    { value: 'za', label: _('Alphabetical Z-A') },
  ];

  const exportAs = async (format: 'csv' | 'anki') => {
    if (format === 'anki' && !anki.guardFileExport()) return;
    const content =
      format === 'csv' ? toCsv(shown) : toAnkiText(shown, await anki.fileExportEntries(shown));
    const filename = format === 'csv' ? 'readest-vocabulary.csv' : 'readest-vocabulary-anki.txt';
    const saved = await appService?.saveFile(filename, content, {
      mimeType: format === 'csv' ? 'text/csv' : 'text/plain',
    });
    eventDispatcher.dispatch('toast', {
      type: saved ? 'info' : 'warning',
      message: saved ? _('Exported successfully') : _('Failed to export vocabulary.'),
      timeout: 2000,
    });
  };

  const rows = useMemo(() => {
    if (state !== 'learning') return shown;
    const groups = new Map<string, VocabularyEntry[]>();
    const rows: (VocabularyEntry | VocabularyEntry[])[] = [];
    for (const word of shown) {
      if (!word.group?.id) {
        rows.push(word);
        continue;
      }
      const key = word.lang + ':' + word.group.id;
      const members = groups.get(key);
      if (members) members.push(word);
      else {
        const group = [word];
        groups.set(key, group);
        rows.push(group);
      }
    }
    return rows;
  }, [shown, state]);
  const wordRow = (e: VocabularyEntry) => (
    <li key={e.id}>
      <button
        type='button'
        aria-label={e.word}
        data-word={e.key}
        aria-current={e.id === detail?.id}
        onClick={() => setSelectedId(e.id)}
        className={clsx(
          'border-base-content/5 flex w-full flex-col items-start border-b px-3 py-2 text-start',
          e.id === detail?.id ? 'bg-base-200' : 'not-eink:hover:bg-base-200/60',
        )}
      >
        <span className='flex w-full items-center gap-2'>
          <span dir='auto' className='min-w-0 truncate font-semibold'>
            {e.word}
          </span>
          {e.state !== 'none' && (
            <span
              className={clsx(
                'rounded-full border px-1.5 text-[10px]',
                e.state === 'learning' ? 'btn-contrast' : 'eink-bordered border-base-content/30',
              )}
            >
              {e.state === 'learning' ? _('Learning') : _('Mastered')}
            </span>
          )}
        </span>
        <SourceLine
          bookTitle={e.occurrences[0]?.bookTitle}
          at={lastSeen(e)}
          className='w-full text-xs'
        />
      </button>
    </li>
  );

  const panel = anki.audioPrompt ? (
    <AnkiAudioPanel onAnswer={anki.answerAudioPrompt} />
  ) : anki.profilesState ? (
    <AnkiProfilesPanel
      {...anki.profilesState}
      languages={languages}
      books={books}
      onSave={anki.saveProfiles}
      onCancel={anki.closeProfiles}
    />
  ) : anki.entryPicker ? (
    <AnkiEntryPanel
      {...anki.entryPicker}
      sync={anki.available}
      onSave={anki.saveEntryPicker}
      onCancel={anki.closeEntryPicker}
    />
  ) : (
    anki.importState && (
      <AnkiImportPanel
        {...anki.importState}
        onImport={anki.runImport}
        onCancel={anki.closeImport}
      />
    )
  );

  if (all.every((e) => e.deletedAt)) {
    return (
      <div className='flex h-full flex-col items-center justify-center gap-4 px-6 py-12 text-center'>
        {panel || (
          <>
            <p className='not-eink:opacity-70 text-sm'>
              {_('Words you look up while reading appear here.')}
            </p>
            {anki.available && (
              <button
                type='button'
                className='btn btn-contrast btn-sm gap-2'
                onClick={() => void anki.openImport()}
              >
                {_('Import from Anki')}
                {anki.premiumBadge && (
                  <span className='badge badge-sm badge-ghost'>{anki.premiumBadge}</span>
                )}
              </button>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='flex items-center gap-2 pb-3'>
        <label className='eink-bordered bg-base-200 not-eink:focus-within:bg-base-300/60 eink:focus-within:ring-2 eink:focus-within:ring-base-content flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full px-3.5'>
          <MdSearch aria-hidden='true' className='text-base-content/50 h-5 w-5 shrink-0' />
          <input
            type='search'
            aria-label={_('Search')}
            placeholder={_('Search words')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className='min-w-0 flex-1 bg-transparent text-sm focus:outline-hidden [&::-webkit-search-cancel-button]:hidden'
          />
          {query && (
            <button
              type='button'
              aria-label={_('Clear')}
              onClick={() => setQuery('')}
              className='-me-2 flex h-8 w-8 shrink-0 items-center justify-center'
            >
              <IoMdCloseCircle className='text-base-content/50 h-4 w-4' />
            </button>
          )}
        </label>
        {anki.available && (
          <button
            type='button'
            aria-label={_('Sync with Anki')}
            title={_('Sync with Anki')}
            disabled={anki.syncing}
            onClick={() => void anki.sync()}
            className='btn btn-ghost btn-circle eink-bordered bg-base-200 h-10 min-h-10 w-10 p-0 disabled:opacity-40'
          >
            <PiArrowsClockwise className='h-5 w-5' />
          </button>
        )}
        <Dropdown
          label={_('Sort by')}
          className='dropdown-bottom dropdown-end'
          buttonClassName='btn btn-ghost btn-circle eink-bordered bg-base-200 h-10 min-h-10 w-10 p-0'
          toggleButton={<MdSort aria-hidden='true' className='h-5 w-5' />}
        >
          <Menu className='dropdown-content no-triangle border-base-300 bg-base-100 z-20 mt-1 min-w-48 rounded-lg border shadow-lg'>
            {sortOptions.map(({ value, label }) => (
              <MenuItem
                key={value}
                label={label}
                toggled={sort === value}
                transient
                onClick={() => setSort(value)}
              />
            ))}
          </Menu>
        </Dropdown>
        <Dropdown
          // With AnkiDroid the menu also imports, so it isn't only Export.
          label={anki.available ? _('More') : _('Export')}
          disabled={!shown.length && !anki.available}
          className='dropdown-bottom dropdown-end'
          buttonClassName='btn btn-ghost btn-circle eink-bordered bg-base-200 h-10 min-h-10 w-10 p-0 disabled:opacity-40'
          toggleButton={
            anki.available ? (
              <PiDotsThreeVertical className='h-5 w-5' />
            ) : (
              <PiExport className='h-5 w-5' />
            )
          }
        >
          <Menu className='dropdown-content no-triangle border-base-300 bg-base-100 z-20 mt-1 min-w-48 rounded-lg border shadow-lg'>
            <MenuItem
              label={_('Export CSV')}
              Icon={PiFileCsv}
              transient
              disabled={!shown.length}
              onClick={() => void exportAs('csv')}
            />
            <MenuItem
              label={_('Export to Anki')}
              description={anki.premiumBadge}
              Icon={PiCardsThree}
              transient
              disabled={!shown.length}
              onClick={() => void exportAs('anki')}
            />
            {anki.available && (
              <MenuItem
                label={_('Import Anki Deck...')}
                description={anki.premiumBadge}
                Icon={PiDownloadSimple}
                transient
                onClick={() => void anki.openImport()}
              />
            )}
            {anki.available && (
              <MenuItem
                label={_('Anki Card Profiles...')}
                description={anki.premiumBadge}
                Icon={PiCards}
                transient
                onClick={() => void anki.openProfiles()}
              />
            )}
            {/* Everywhere: the file export puts the entries on its cards too. */}
            <MenuItem
              label={_('Dictionary for Anki Cards...')}
              description={anki.premiumBadge}
              Icon={PiBookOpenText}
              transient
              onClick={() => void anki.openEntryPicker()}
            />
            {anki.available && anki.audioDeclined && (
              <MenuItem
                label={_('Add Audio to Anki Cards')}
                Icon={PiSpeakerHigh}
                transient
                // Its Sync would run alongside the one in progress.
                disabled={anki.syncing}
                onClick={anki.addAudio}
              />
            )}
          </Menu>
        </Dropdown>
      </div>

      {/* Language comes first (#8022): each language's words are a list of their own. */}
      {languages.length > 1 && (
        <div
          role='group'
          aria-label={_('Language')}
          // Arrows pick the next language. Capture phase: Dialog stops every
          // keydown at its own node, so a bubbling handler never runs.
          onKeyDownCapture={(e) => {
            const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
            const step = { ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1 }[e.key];
            const tabs = [...e.currentTarget.querySelectorAll('button')];
            const tab = step && tabs[tabs.indexOf(e.target as HTMLButtonElement) + step];
            if (!tab) return;
            e.preventDefault();
            tab.focus();
            tab.click();
          }}
          className='no-scrollbar -mx-4 flex scroll-px-4 items-center gap-1 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:scroll-px-6 sm:px-6'
        >
          {[
            { value: '', label: _('All'), count: languages.reduce((n, l) => n + l.count, 0) },
            ...languages,
          ].map((l) => (
            <button
              key={l.value}
              type='button'
              aria-pressed={lang === l.value}
              onClick={() => setLang(l.value)}
              className={clsx(
                'flex h-9 shrink-0 items-center gap-1.5 rounded-full px-4 font-medium whitespace-nowrap',
                lang === l.value
                  ? 'eink-bordered bg-base-200'
                  : 'not-eink:text-base-content/60 not-eink:hover:text-base-content',
              )}
            >
              <span>{l.label}</span>
              <span className='not-eink:opacity-60 text-xs tabular-nums'>{l.count}</span>
            </button>
          ))}
        </div>
      )}

      <div
        role='group'
        aria-label={_('Filter')}
        className='no-scrollbar -mx-4 flex scroll-px-4 items-center gap-2 overflow-x-auto px-4 pb-3 sm:-mx-6 sm:scroll-px-6 sm:px-6'
      >
        {stateFilters.map((f) => {
          const active = state === f.state;
          const count = f.state
            ? byProfile.filter((e) => e.state === f.state).length
            : byProfile.length;
          return (
            <button
              key={f.label}
              type='button'
              aria-pressed={active}
              onClick={() => setState(f.state)}
              className={clsx(
                'flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm whitespace-nowrap',
                active ? 'btn-contrast' : 'eink-bordered bg-base-200 not-eink:hover:bg-base-300/60',
              )}
            >
              <span>{f.label}</span>
              <span className='not-eink:opacity-60 text-xs tabular-nums'>{count}</span>
            </button>
          );
        })}
        <FilterChip
          icon={PiBooks}
          label={_('Book')}
          value={selectedBookGroup?.id ?? ''}
          onChange={(id) => setBookGroup(bookGroups.find((group) => group.id === id))}
          options={[
            { value: '', label: _('All Books') },
            ...bookGroups.map((group) => ({ value: group.id, label: group.label })),
          ]}
        />
        {profiles.length > 0 && (
          <FilterChip
            icon={PiCards}
            label={_('Profile')}
            value={profileId}
            onChange={setProfileId}
            options={[
              { value: '', label: _('All Profiles') },
              { value: READEST_CARDS, label: _('Readest Vocabulary') },
              ...profiles.map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
        )}
      </div>

      <div className='border-base-content/10 flex min-h-0 flex-1 border-t'>
        {panel || (
          <>
            <ul
              aria-label={_('Words')}
              className={clsx(
                'min-h-0 w-full overflow-y-auto sm:w-2/5 sm:border-e sm:border-base-content/10',
                detail ? 'hidden sm:block' : 'block',
              )}
            >
              {rows.map((row) => {
                if (!Array.isArray(row)) return wordRow(row);
                const first = row[0]!;
                const parent = entries[first.group!.parent];
                if (
                  (row.length === 1 && parent === first) ||
                  !parent ||
                  parent.deletedAt ||
                  parent.group?.id !== first.group?.id
                )
                  return row.map(wordRow);
                return (
                  <li key={first.group!.id}>
                    <details>
                      <summary className='hover:bg-base-200 min-h-11 cursor-pointer px-3 py-3 font-semibold break-words'>
                        <bdi>{parent.word}</bdi> (+{row.length - Number(row.includes(parent))})
                      </summary>
                      <ul className='ps-3'>{row.map(wordRow)}</ul>
                    </details>
                  </li>
                );
              })}
              {!shown.length && (
                <li className='not-eink:opacity-60 p-4 text-center text-sm'>
                  {_('No words match')}
                </li>
              )}
            </ul>
            <div className={clsx('min-h-0 min-w-0 flex-1', detail ? 'flex' : 'hidden sm:flex')}>
              {detail ? (
                <VocabularyDetail
                  entry={detail}
                  dictionariesLoad={dictionariesLoad}
                  onBack={() => setSelectedId(null)}
                  onOpenBook={onOpenBook}
                />
              ) : (
                <p className='not-eink:opacity-60 m-auto p-4 text-sm'>{_('Select a word')}</p>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default VocabularyView;
