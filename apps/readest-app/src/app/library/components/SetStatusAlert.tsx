import clsx from 'clsx';
import * as React from 'react';
import { PiX } from 'react-icons/pi';
import { ReadingStatus } from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';

interface SetStatusAlertProps {
  selectedCount: number;
  safeAreaBottom: number;
  /** The first and last number of the series books that can be finished together. */
  seriesRange?: { first: string | number; last: string | number };
  onCancel: () => void;
  onUpdateStatus: (status: ReadingStatus | undefined) => void;
  onFinishSeriesRange: () => void;
}

const SetStatusAlert: React.FC<SetStatusAlertProps> = ({
  selectedCount,
  safeAreaBottom,
  seriesRange,
  onCancel,
  onUpdateStatus,
  onFinishSeriesRange,
}) => {
  const _ = useTranslation();
  const divRef = useKeyDownActions({ onCancel });

  const finishedClassName =
    'not-eink:bg-success/15 not-eink:text-success not-eink:border-success/20 eink-bordered';
  const statusButtons = [
    {
      label: _('Mark as Unread'),
      onClick: () => onUpdateStatus('unread'),
      className:
        'not-eink:bg-amber-500/15 not-eink:text-amber-600 dark:not-eink:text-amber-400 not-eink:border-amber-500/20 eink-bordered',
    },
    {
      label: _('Mark as Finished'),
      onClick: () => onUpdateStatus('finished'),
      className: finishedClassName,
    },
    ...(seriesRange
      ? [
          {
            label: _('Mark #{{first}}–#{{last}} as Finished', seriesRange),
            onClick: onFinishSeriesRange,
            className: finishedClassName,
          },
        ]
      : []),
    {
      label: _('Mark as On hold'),
      onClick: () => onUpdateStatus('abandoned'),
      className:
        'not-eink:bg-slate-500/15 not-eink:text-slate-600 dark:not-eink:text-slate-300 not-eink:border-slate-500/20 eink-bordered',
    },
    {
      label: _('Clear Status'),
      onClick: () => onUpdateStatus(undefined),
      className:
        'not-eink:bg-base-300 not-eink:text-base-content not-eink:border-base-content/10 eink-bordered',
    },
  ];

  return (
    <div
      ref={divRef}
      className={clsx('status-alert fixed bottom-0 left-0 right-0 z-50 flex justify-center')}
      style={{
        paddingBottom: `${safeAreaBottom + 16}px`,
      }}
    >
      <div
        className={clsx(
          'flex w-auto max-w-[90vw] flex-col gap-3',
          'border-base-content/10 bg-base-200/95 rounded-2xl border p-4',
          'shadow-lg backdrop-blur-xs',
        )}
      >
        {/* Header with close button for small screens */}
        <div className='relative flex items-center justify-center'>
          <div className='text-center text-sm font-medium'>
            {_('Set status for {{count}} book(s)', { count: selectedCount })}
          </div>
          <button
            className={clsx(
              'absolute end-0 flex items-center justify-center',
              'rounded-full p-1.5 transition-colors text-base-content/70 hover:text-base-content',
              'sm:hidden',
            )}
            onClick={onCancel}
            aria-label={_('Cancel')}
          >
            <PiX className='size-5' />
          </button>
        </div>
        <div className='flex flex-wrap items-center justify-center gap-2'>
          {statusButtons.map(({ label, onClick, className }) => (
            <button
              key={label}
              className={clsx(
                'flex items-center gap-2 rounded-full border px-4 py-2',
                'shadow-xs transition-all duration-200 ease-out active:scale-[0.97]',
                className,
              )}
              onClick={onClick}
            >
              <span className='text-sm font-medium'>{label}</span>
            </button>
          ))}
          <button
            className={clsx(
              'hidden items-center gap-2 rounded-full border px-4 py-2',
              'not-eink:bg-base-300 not-eink:text-base-content not-eink:border-base-content/10 not-eink:shadow-xs',
              'eink-bordered',
              'transition-all duration-200 ease-out active:scale-[0.97]',
              'sm:flex',
            )}
            onClick={onCancel}
          >
            <span className='text-sm font-medium'>{_('Cancel')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default SetStatusAlert;
