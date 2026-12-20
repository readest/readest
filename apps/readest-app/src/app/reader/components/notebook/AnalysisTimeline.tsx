'use client';

import React, { useMemo, useState } from 'react';
import { BookOpenIcon, TrendingUpIcon } from 'lucide-react';

import { useTranslation } from '@/hooks/useTranslation';
import { buildTimeline } from '@/services/ai/digest/ledger';
import type { ChapterDigest } from '@/services/ai/digest/types';

interface AnalysisTimelineProps {
  chapters: ChapterDigest[];
  onJumpToSection: (sectionIndex: number) => void;
}

/** Importance thresholds, matching the chapter prompt's 1/2/3 scale. */
const FILTERS = [
  { id: 'all', min: 1 },
  { id: 'plot', min: 2 },
  { id: 'turning', min: 3 },
] as const;

type FilterId = (typeof FILTERS)[number]['id'];

/**
 * Cross-chapter timeline over the chapter digests' events. The per-chapter
 * entries already show their events; this view is for reading the book's arc
 * in one column and filtering it down to what moved the plot.
 */
export const AnalysisTimeline: React.FC<AnalysisTimelineProps> = ({
  chapters,
  onJumpToSection,
}) => {
  const _ = useTranslation();
  const [filter, setFilter] = useState<FilterId>('all');
  const minimum = FILTERS.find((item) => item.id === filter)?.min ?? 1;
  const filterLabels: Record<FilterId, string> = {
    all: _('All events'),
    plot: _('Plot'),
    turning: _('Turning points'),
  };

  const entries = useMemo(
    () => buildTimeline(chapters).filter((entry) => entry.importance >= minimum),
    [chapters, minimum],
  );

  if (entries.length === 0) {
    return (
      <div className='text-base-content/45 flex flex-col items-center gap-2 px-4 py-6 text-center text-xs'>
        <TrendingUpIcon className='text-base-content/25 size-6' />
        <p>
          {filter === 'all'
            ? _('No events were recorded in this digest yet.')
            : _('No events at this level of importance.')}
        </p>
      </div>
    );
  }

  return (
    <div className='flex flex-col gap-3'>
      <div
        className='bg-base-200/60 grid grid-cols-3 gap-0.5 rounded-lg p-0.5'
        role='group'
        aria-label={_('Timeline filter')}
      >
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type='button'
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
            className={
              filter === item.id
                ? 'bg-base-100 text-base-content min-h-7 rounded-md px-2 text-xs font-medium shadow-xs'
                : 'text-base-content/60 hover:text-base-content min-h-7 rounded-md px-2 text-xs transition-colors'
            }
          >
            {filterLabels[item.id]}
          </button>
        ))}
      </div>

      <ol className='flex flex-col gap-3'>
        {entries.map((entry, index) => {
          const startsChapter =
            index === 0 || entries[index - 1]?.sectionIndex !== entry.sectionIndex;
          return (
            <li key={`${entry.sectionIndex}-${index}`} className='flex flex-col gap-1'>
              {startsChapter && (
                <button
                  type='button'
                  onClick={() => onJumpToSection(entry.sectionIndex)}
                  className='text-base-content/50 hover:text-base-content inline-flex items-center gap-1 self-start text-[11px] font-medium'
                >
                  <BookOpenIcon className='size-3' />
                  <span className='text-base-content/45'>[{entry.sectionIndex + 1}]</span>
                  {entry.chapterTitle}
                </button>
              )}
              <div className='border-base-300/70 bg-base-100 flex items-start gap-2 rounded-lg border px-2.5 py-2'>
                {entry.importance >= 2 && (
                  <span className='border-base-300 text-base-content/60 mt-0.5 shrink-0 rounded border px-1 py-0.5 text-[10px] leading-none'>
                    {entry.importance === 3 ? _('Turning point') : _('Plot')}
                  </span>
                )}
                <button
                  type='button'
                  onClick={() => onJumpToSection(entry.sectionIndex)}
                  className='text-base-content min-w-0 flex-1 text-left text-xs leading-5'
                >
                  {entry.text}
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
