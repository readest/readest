import clsx from 'clsx';
import React from 'react';
import { MdChevronRight } from 'react-icons/md';
import { useSettingsSubPageBack } from './settingsSubPageBack';

interface SubPageHeaderProps {
  /** Label of the parent panel (the "back" target). */
  parentLabel: string;
  /** Label of the current sub-page. */
  currentLabel: string;
  /**
   * One-line explanation of what this sub-page does. Required by DESIGN.md §2.8
   * for every sub-page; skip only when the breadcrumb already says everything.
   * Accepts ReactNode so callers can embed `<a>` links etc.
   */
  description?: React.ReactNode;
  /** Click handler for the parent breadcrumb (returns to list view). */
  onBack: () => void;
  /** Optional trailing content (e.g. Edit / Delete toggles). */
  rightSlot?: React.ReactNode;
  /**
   * The current label is content, such as a book's title, rather than a
   * page's name: on a narrow row it is cut, and the parent keeps its name.
   */
  cutCurrentLabel?: boolean;
  /** The parent label is content, such as a character's name. */
  parentIsContent?: boolean;
}

/**
 * Settings sub-page header. Canonical shape for any sub-page that pushes off a
 * parent panel's boxed list — Dictionaries, Integrations sub-pages, future
 * Reading Statistics drill-downs, etc. See DESIGN.md §2.8 / §5 / §6.
 *
 * The parent label uses the same `text-lg font-semibold tracking-tight` as the
 * parent panel's h2 so the word stays in place visually as the user navigates
 * in/out — the only change is a chevron + current page appearing alongside (a
 * "navigation morph" rather than a layout shift).
 *
 * The description renders below the breadcrumb row, inheriting the
 * `.settings-content` body size (14px desktop / 16px mobile).
 *
 * Escape and Android Back take the same way out as the breadcrumb: the header
 * registers this page on the Settings back stack, so the dialog steps out of
 * the page instead of closing under the reader.
 */
const SubPageHeader: React.FC<SubPageHeaderProps> = ({
  parentLabel,
  currentLabel,
  description,
  onBack,
  rightSlot,
  cutCurrentLabel,
  parentIsContent,
}) => {
  useSettingsSubPageBack(onBack, currentLabel);

  return (
    <div className={clsx(description ? 'mb-6' : 'mb-4', 'px-4')}>
      <div className='mb-1.5 flex w-full items-center justify-between gap-2'>
        {/* On a narrow row only the parent shrinks, on one line, so the page
            you're on keeps its full name. That name is cut only when it would
            leave the parent less than a 1.5em stub ("S…") beside the chevron and
            its gaps (2.25rem); the row grows so that 100% is the room it has. */}
        <div className='flex min-w-0 grow items-center gap-2 text-lg font-semibold tracking-tight'>
          <button
            type='button'
            onClick={onBack}
            className={clsx(
              'hover:text-primary touch-target transition-colors duration-150 focus-visible:underline focus-visible:outline-hidden',
              cutCurrentLabel ? 'shrink-0' : 'min-w-[1.5em]',
            )}
          >
            {/* Cut inside the button: a clip on the button would cut its hit area too. */}
            <span className='block truncate' dir={parentIsContent ? 'auto' : undefined}>
              {parentLabel}
            </span>
          </button>
          <MdChevronRight
            aria-hidden='true'
            className='text-base-content/40 h-5 w-5 shrink-0 rtl:-scale-x-100'
          />
          <span
            className={clsx(
              'text-base-content/70 truncate',
              cutCurrentLabel ? 'min-w-0' : 'max-w-[calc(100%-2.25rem-1.5em)] shrink-0',
            )}
            // content keeps its own direction, so it is cut at its own end
            dir={cutCurrentLabel ? 'auto' : undefined}
            title={cutCurrentLabel ? currentLabel : undefined}
          >
            {currentLabel}
          </span>
        </div>
        {rightSlot}
      </div>
      {/* No explicit text-sm — description inherits .settings-content
          font-size (14px desktop / 16px mobile per src/styles/globals.css). */}
      {description && <p className='text-base-content/70 leading-relaxed'>{description}</p>}
    </div>
  );
};

export default SubPageHeader;
