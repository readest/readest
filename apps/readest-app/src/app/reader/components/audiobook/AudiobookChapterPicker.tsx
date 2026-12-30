'use client';

import { useMemo, useState } from 'react';
import { MdCheck, MdClose, MdPlayArrow, MdStop } from 'react-icons/md';

import { Toggle } from '@/components/primitives/toggle';
import { SettingLabel } from '@/components/settings/primitives';
import { useCloseOnEscape } from '@/hooks/useCloseOnEscape';
import { useTranslation } from '@/hooks/useTranslation';
import type { AudiobookChapter } from '@/types/book';
import SearchInput from '@/components/SearchInput';

export const formatAudiobookTimecode = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
};

interface AudiobookChapterPickerProps {
  chapters: AudiobookChapter[];
  value: string;
  previewingId: string | null;
  realign: boolean;
  onRealignChange: (realign: boolean) => void;
  onSelect: (chapterId: string) => void;
  onPreview: (chapter: AudiobookChapter) => void;
  onClose: () => void;
}

const AudiobookChapterPicker = ({
  chapters,
  value,
  previewingId,
  realign,
  onRealignChange,
  onSelect,
  onPreview,
  onClose,
}: AudiobookChapterPickerProps) => {
  const _ = useTranslation();
  const [query, setQuery] = useState('');
  useCloseOnEscape(true, onClose);
  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return chapters;
    return chapters.filter((chapter) => chapter.label.toLocaleLowerCase().includes(normalized));
  }, [chapters, query]);

  return (
    <div className='eink-bordered border-base-300 bg-base-100 mt-3 overflow-hidden rounded-lg border'>
      <div className='border-base-200 flex items-center gap-2 border-b p-2'>
        <SearchInput
          className='input input-sm eink-bordered min-w-0 flex-1 border-transparent'
          aria-label={_('Search audio chapters')}
          placeholder={_('Search audio chapters')}
          value={query}
          onChange={setQuery}
          autoFocus
        />
        <button
          type='button'
          className='btn btn-ghost btn-sm btn-square'
          aria-label={_('Close audio chapter picker')}
          onClick={onClose}
        >
          <MdClose className='h-5 w-5' />
        </button>
      </div>
      <label className='border-base-200 flex cursor-pointer items-center justify-between gap-3 border-b px-3 py-2'>
        <span className='min-w-0'>
          <SettingLabel className='block'>{_('Realign Later Chapters')}</SettingLabel>
          <span className='text-neutral-content block text-[0.85em]'>
            {_('Each later chapter takes the next track.')}
          </span>
        </span>
        <Toggle
          className='toggle-sm shrink-0'
          checked={realign}
          onChange={(event) => onRealignChange(event.target.checked)}
        />
      </label>
      <div
        className='divide-base-200 max-h-64 overflow-y-auto divide-y'
        role='listbox'
        aria-label={_('Audio chapters')}
      >
        <button
          type='button'
          role='option'
          aria-selected={!value}
          className='hover:bg-base-200 flex min-h-11 w-full items-center gap-3 px-3 py-2 text-start'
          onClick={() => onSelect('')}
        >
          <span className='min-w-0 flex-1'>{_('No audio')}</span>
          {!value && <MdCheck className='h-5 w-5 shrink-0' />}
        </button>
        {filtered.map((chapter) => {
          const selected = chapter.id === value;
          const previewing = chapter.id === previewingId;
          return (
            <div key={chapter.id} className='flex min-h-12 items-center gap-1 pe-2'>
              <button
                type='button'
                role='option'
                aria-selected={selected}
                className='hover:bg-base-200 flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-start'
                onClick={() => onSelect(chapter.id)}
              >
                <span className='min-w-0 flex-1 truncate'>
                  {chapter.label} · {formatAudiobookTimecode(chapter.end - chapter.start)}
                </span>
                {selected && <MdCheck className='h-5 w-5 shrink-0' />}
              </button>
              <button
                type='button'
                className='btn btn-ghost btn-sm btn-square shrink-0'
                aria-label={
                  previewing
                    ? _('Stop previewing {{chapter}}', { chapter: chapter.label })
                    : _('Preview {{chapter}}', { chapter: chapter.label })
                }
                onClick={() => onPreview(chapter)}
              >
                {previewing ? <MdStop className='h-5 w-5' /> : <MdPlayArrow className='h-5 w-5' />}
              </button>
            </div>
          );
        })}
        {filtered.length === 0 && (
          <p className='text-neutral-content px-3 py-5 text-center text-sm'>
            {_('No matching audio chapters')}
          </p>
        )}
      </div>
    </div>
  );
};

export default AudiobookChapterPicker;
