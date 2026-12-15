import clsx from 'clsx';
import React, { useId, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import Alert from './Alert';

const OptionRow: React.FC<{
  label: string;
  description?: string;
  checked: boolean;
  destructive?: boolean;
  radioGroup?: string;
  onChange: (checked: boolean) => void;
}> = ({ label, description, checked, destructive = false, radioGroup, onChange }) => {
  const descriptionId = useId();
  const danger = checked && destructive;
  return (
    <label
      className={clsx(
        'eink-bordered flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors',
        danger
          ? 'not-eink:border-error/40 not-eink:bg-error/10'
          : 'not-eink:border-base-content/10 not-eink:bg-base-100/60',
      )}
    >
      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <span className={clsx('text-sm font-medium', danger && 'not-eink:text-error')}>
          {label}
        </span>
        {description && (
          <span id={descriptionId} className='text-neutral-content text-xs'>
            {description}
          </span>
        )}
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
        onChange={(e) => onChange(e.target.checked)}
        // Choose the focused option on Enter before Alert can confirm it.
        onKeyDownCapture={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          e.stopPropagation();
          onChange(radioGroup ? true : !checked);
        }}
        aria-label={label}
        aria-describedby={description ? descriptionId : undefined}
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
  deviceOnlyHasNonCloud?: boolean;
  hasCloudCopies?: boolean;
  onCancel: () => void;
  onConfirm: (purgeData: boolean) => void;
  onConfirmDeviceOnly?: () => void;
}> = ({
  title,
  message,
  showPurgeToggle = false,
  deviceOnlyCount = 0,
  deviceOnlyHasNonCloud = false,
  hasCloudCopies = true,
  onCancel,
  onConfirm,
  onConfirmDeviceOnly,
}) => {
  const _ = useTranslation();
  const [purgeData, setPurgeData] = useState(false);
  const [deviceOnly, setDeviceOnly] = useState(false);
  const scopeGroup = useId();
  const showScopeOptions = !!onConfirmDeviceOnly && deviceOnlyCount > 0;

  return (
    <Alert
      title={deviceOnly ? _('Confirm Removal') : title}
      // The device-only option gives its own count.
      message={deviceOnly ? undefined : message}
      confirmLabel={deviceOnly ? _('Remove') : purgeData ? _('Purge & Delete') : _('Delete')}
      confirmButtonClassName={purgeData && !deviceOnly ? 'btn-error' : 'btn-warning'}
      onCancel={onCancel}
      onConfirm={() => (deviceOnly ? onConfirmDeviceOnly?.() : onConfirm(purgeData))}
    >
      {showScopeOptions && (
        <div role='radiogroup' aria-label={_('Removal scope')} className='flex flex-col gap-2'>
          <OptionRow
            label={hasCloudCopies ? _('Remove from Cloud & Device') : _('Delete')}
            description={
              hasCloudCopies
                ? _('Delete the selected books from your library, including any cloud copies.')
                : undefined
            }
            radioGroup={scopeGroup}
            checked={!deviceOnly}
            onChange={() => setDeviceOnly(false)}
          />
          <OptionRow
            label={_('Remove from Device Only')}
            description={
              deviceOnlyHasNonCloud
                ? _(
                    'Remove the downloaded files of {{count}} book(s) from this device. You can download them again later.',
                    { count: deviceOnlyCount },
                  )
                : _(
                    'Remove the downloaded files of {{count}} book(s) and keep them in the cloud.',
                    { count: deviceOnlyCount },
                  )
            }
            radioGroup={scopeGroup}
            checked={deviceOnly}
            onChange={() => setDeviceOnly(true)}
          />
        </div>
      )}
      {showPurgeToggle && !deviceOnly && (
        <OptionRow
          label={_('Purge all reading data')}
          description={
            purgeData
              ? _(
                  'This permanently erases reading progress, notes, and bookmarks. This cannot be undone.',
                )
              : _('Also erase reading progress, notes, and bookmarks.')
          }
          checked={purgeData}
          destructive
          onChange={setPurgeData}
        />
      )}
    </Alert>
  );
};

export default DeleteConfirmAlert;
