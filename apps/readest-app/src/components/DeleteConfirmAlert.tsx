import clsx from 'clsx';
import React, { useId, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import Alert from './Alert';

const OptionRow: React.FC<{
  label: string;
  description: React.ReactNode;
  checked: boolean;
  disabled?: boolean;
  destructive?: boolean;
  radioGroup?: string;
  onChange: (checked: boolean) => void;
}> = ({
  label,
  description,
  checked,
  disabled = false,
  destructive = false,
  radioGroup,
  onChange,
}) => {
  const descriptionId = useId();
  const danger = checked && destructive;
  return (
    <label
      className={clsx(
        'eink-bordered flex items-center gap-3 rounded-lg border p-3 transition-colors',
        disabled ? 'not-eink:opacity-50' : 'cursor-pointer',
        danger
          ? 'not-eink:border-error/40 not-eink:bg-error/10'
          : 'not-eink:border-base-content/10 not-eink:bg-base-100/60',
      )}
    >
      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <span className={clsx('text-sm font-medium', danger && 'not-eink:text-error')}>
          {label}
        </span>
        <span id={descriptionId} className='text-neutral-content text-xs'>
          {description}
        </span>
      </div>
      <input
        type={radioGroup ? 'radio' : 'checkbox'}
        name={radioGroup}
        className={clsx(
          'shrink-0',
          radioGroup ? 'radio radio-sm eink:border-base-content' : 'toggle toggle-sm',
          danger && 'not-eink:toggle-error',
        )}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        // Choose the focused option on Enter before Alert can confirm it.
        onKeyDownCapture={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          e.stopPropagation();
          onChange(radioGroup ? true : !checked);
        }}
        aria-label={label}
        aria-describedby={descriptionId}
      />
    </label>
  );
};

/**
 * Delete confirmation alert with an optional, opt-in "purge all reading data"
 * toggle. Used by both the single-book delete (BookDetailModal) and the
 * bulk/multi-select delete (Bookshelf), so the same purge-on-delete affordance
 * covers every standard delete path (issue #4698).
 *
 * The toggle defaults to OFF and is ephemeral — it resets every time the alert
 * mounts. When turned ON the confirm action escalates to a destructive purge
 * (wipes the book's reading progress, notes, and bookmarks), signalled by the
 * red button + relabel so the irreversible choice reads clearly even on e-ink
 * where colour alone is not enough.
 *
 * Bulk deletion also offers a device-only scope for the `deviceOnlyCount`
 * selected books that can be downloaded again. That scope uses
 * `onConfirmDeviceOnly`, which keeps every book in the library.
 */
const DeleteConfirmAlert: React.FC<{
  title: string;
  message: string;
  showPurgeToggle?: boolean;
  deviceOnlyCount?: number;
  onCancel: () => void;
  onConfirm: (purgeData: boolean) => void;
  onConfirmDeviceOnly?: () => void;
}> = ({
  title,
  message,
  showPurgeToggle = false,
  deviceOnlyCount = 0,
  onCancel,
  onConfirm,
  onConfirmDeviceOnly,
}) => {
  const _ = useTranslation();
  const [purgeData, setPurgeData] = useState(false);
  const [deviceOnly, setDeviceOnly] = useState(false);
  const scopeGroup = useId();
  // A device-only removal keeps the reading data.
  const purge = purgeData && !deviceOnly;
  const showScopeOptions = !!onConfirmDeviceOnly && deviceOnlyCount > 0;

  return (
    <Alert
      title={deviceOnly ? _('Confirm Removal') : title}
      // The device-only option gives its own count.
      message={message}
      messageHidden={deviceOnly}
      confirmLabel={deviceOnly ? _('Remove') : purge ? _('Purge & Delete') : _('Delete')}
      confirmButtonClassName={purge ? 'btn-error' : 'btn-warning'}
      onCancel={onCancel}
      onConfirm={() => (deviceOnly ? onConfirmDeviceOnly?.() : onConfirm(purgeData))}
    >
      {showScopeOptions && (
        <div role='radiogroup' aria-label={_('Removal scope')} className='flex flex-col gap-2'>
          <OptionRow
            label={_('Remove from Cloud & Device')}
            description={_(
              'Delete the selected books from your library, including any cloud copies.',
            )}
            radioGroup={scopeGroup}
            checked={!deviceOnly}
            onChange={() => setDeviceOnly(false)}
          />
          <OptionRow
            label={_('Remove from Device Only')}
            description={_(
              'Remove the downloaded files of {{count}} book(s) and keep them in the cloud.',
              { count: deviceOnlyCount },
            )}
            radioGroup={scopeGroup}
            checked={deviceOnly}
            onChange={() => setDeviceOnly(true)}
          />
        </div>
      )}
      {showPurgeToggle && (
        <OptionRow
          label={_('Purge all reading data')}
          description={
            // Both take their space, so the row keeps its height.
            <span className='grid *:[grid-area:1/1]'>
              <span className={clsx(!purge && 'invisible')}>
                {_(
                  'This permanently erases reading progress, notes, and bookmarks. This cannot be undone.',
                )}
              </span>
              <span className={clsx(purge && 'invisible')}>
                {_('Also erase reading progress, notes, and bookmarks.')}
              </span>
            </span>
          }
          checked={purge}
          disabled={deviceOnly}
          destructive
          onChange={setPurgeData}
        />
      )}
    </Alert>
  );
};

export default DeleteConfirmAlert;
