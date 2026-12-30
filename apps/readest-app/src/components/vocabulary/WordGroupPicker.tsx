import clsx from 'clsx';
import { useId, useState } from 'react';
import SearchInput from '@/components/SearchInput';
import { useTranslation } from '@/hooks/useTranslation';
import { normalizeWordKey } from '@/services/vocabulary/entry';
import type { VocabularyEntry } from '@/services/vocabulary/types';

interface Props {
  word: VocabularyEntry;
  choices: VocabularyEntry[];
  leaving: boolean;
  onChoose: (id: string) => void;
  onCancel: () => void;
}

const WordGroupPicker = ({ word, choices, leaving, onChoose, onCancel }: Props) => {
  const _ = useTranslation();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [id, setId] = useState('');
  const selected = choices.find((e) => e.id === id);
  const search = normalizeWordKey(query);
  const matches = choices.filter((e) => e.key.includes(search));
  const exact = matches.findIndex((e) => e.key === search);
  if (exact > 0) matches.unshift(...matches.splice(exact, 1));
  const label = leaving ? _('Choose a new parent') : _('Group with');
  return (
    <div className='eink-bordered bg-base-200/50 mt-3 flex flex-col gap-2 rounded-lg p-3 text-sm'>
      <label htmlFor={searchId}>{label}</label>
      <SearchInput
        id={searchId}
        className='input eink-bordered h-12 w-full text-base [&>button]:min-w-11'
        placeholder={_('Search')}
        value={query}
        onChange={(value) => {
          setId('');
          setQuery(value);
        }}
      />
      <div className='max-h-40 overflow-y-auto'>
        {matches.slice(0, 30).map((e) => (
          <button
            key={e.id}
            type='button'
            aria-pressed={e === selected}
            className={clsx(
              'eink-bordered flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-start',
              e === selected ? 'btn-contrast' : 'hover:bg-base-200',
            )}
            onClick={() => setId(e.id)}
          >
            <bdi className='truncate font-semibold'>{e.word}</bdi>
            <bdi className='min-w-0 flex-1 truncate'>{e.hint}</bdi>
          </button>
        ))}
        {!matches.length && _('No words match')}
      </div>
      {!leaving && selected?.hint && word.hint && selected.hint !== word.hint && (
        <p className='break-words'>
          {_('This will replace your hint with “{{hint}}”.', { hint: selected.hint })}
        </p>
      )}
      <div className='flex flex-wrap justify-end gap-2'>
        <button type='button' className='btn btn-ghost btn-sm min-h-11' onClick={onCancel}>
          {_('Cancel')}
        </button>
        <button
          type='button'
          className='btn btn-contrast btn-sm min-h-11 disabled:opacity-40'
          disabled={!selected}
          onClick={() => onChoose(id)}
        >
          {leaving ? _('Confirm') : _('Group words')}
        </button>
      </div>
    </div>
  );
};

export default WordGroupPicker;
