'use client';

import React, { useMemo, useState } from 'react';
import { FlagIcon } from 'lucide-react';

import { useTranslation } from '@/hooks/useTranslation';
import { buildForeshadowingLedger } from '@/services/ai/digest/ledger';
import type { ChapterDigest } from '@/services/ai/digest/types';

interface AnalysisForeshadowingProps {
  chapters: ChapterDigest[];
  onJumpToSection: (sectionIndex: number) => void;
}

type LedgerFilter = 'all' | 'open';

/**
 * The book's planted threads and whether the digest ever paid them off.
 * "Open" is the interesting filter: a thread the digest never resolves is
 * either a hook for later or a gap in the summary.
 */
export const AnalysisForeshadowing: React.FC<AnalysisForeshadowingProps> = ({
  chapters,
  onJumpToSection,
}) => {
  const _ = useTranslation();
  const [filter, setFilter] = useState<LedgerFilter>('all');

  const entries = useMemo(() => buildForeshadowingLedger(chapters), [chapters]);
  const openCount = entries.filter((entry) => entry.paidAt === null).length;
  const visible = filter === 'open' ? entries.filter((entry) => entry.paidAt === null) : entries;

  if (entries.length === 0) {
    return (
      <div className='text-base-content/45 flex flex-col items-center gap-2 px-4 py-6 text-center text-xs'>
        <FlagIcon className='text-base-content/25 size-6' />
        <p>{_('No foreshadowing was recorded in this digest yet.')}</p>
      </div>
    );
  }

  return (
    <div className='flex flex-col gap-3'>
      <div
        className='bg-base-200/60 grid grid-cols-2 gap-0.5 rounded-lg p-0.5'
        role='group'
        aria-label={_('Foreshadowing filter')}
      >
        <button
          type='button'
          aria-pressed={filter === 'all'}
          onClick={() => setFilter('all')}
          className={
            filter === 'all'
              ? 'bg-base-100 text-base-content min-h-7 rounded-md px-2 text-xs font-medium shadow-xs'
              : 'text-base-content/60 hover:text-base-content min-h-7 rounded-md px-2 text-xs transition-colors'
          }
        >
          {_('All threads')}
        </button>
        <button
          type='button'
          aria-pressed={filter === 'open'}
          onClick={() => setFilter('open')}
          className={
            filter === 'open'
              ? 'bg-base-100 text-base-content min-h-7 rounded-md px-2 text-xs font-medium shadow-xs'
              : 'text-base-content/60 hover:text-base-content min-h-7 rounded-md px-2 text-xs transition-colors'
          }
        >
          {_('Open ({{count}})', { count: openCount })}
        </button>
      </div>

      {visible.length === 0 ? (
        <div className='text-base-content/45 px-4 py-6 text-center text-xs'>
          {_('Every planted thread was paid off.')}
        </div>
      ) : (
        <ul className='flex flex-col gap-1.5'>
          {visible.map((entry) => (
            <li
              key={`${entry.sectionIndex}-${entry.text}`}
              className='border-base-300/70 bg-base-100 rounded-lg border px-2.5 py-2'
            >
              <button
                type='button'
                onClick={() => onJumpToSection(entry.sectionIndex)}
                className='text-base-content block w-full text-left text-xs leading-5'
              >
                {entry.text}
              </button>
              <div className='mt-1 flex items-center justify-between gap-2 text-[11px]'>
                <button
                  type='button'
                  onClick={() => onJumpToSection(entry.sectionIndex)}
                  className='text-base-content/45 hover:text-base-content'
                >
                  [{entry.sectionIndex + 1}] {entry.chapterTitle}
                </button>
                {entry.paidAt === null ? (
                  <span className='border-warning/50 text-warning shrink-0 rounded border px-1 py-0.5 leading-none'>
                    {_('Unresolved')}
                  </span>
                ) : (
                  <button
                    type='button'
                    onClick={() => onJumpToSection(entry.paidAt ?? entry.sectionIndex)}
                    className='text-primary shrink-0 hover:underline'
                  >
                    {_('Paid in ch. {{index}}', { index: (entry.paidAt ?? 0) + 1 })}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
