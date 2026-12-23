import React, { useId } from 'react';
import clsx from 'clsx';
import { MdOutlineInfo, MdLock, MdLockOpen, MdError, MdRestartAlt } from 'react-icons/md';

import { useTranslation } from '@/hooks/useTranslation';

// A field is an entry row of a boxed list (DESIGN.md §5): a small label over
// the value. The card draws the boundary, so the field has no chrome and only
// lifts on hover and focus.
const inputStyles = clsx(
  'settings-content -mx-2 w-[calc(100%+1rem)] rounded-md bg-transparent px-2 py-1',
  'transition-colors duration-150 hover:bg-base-200/60 focus:bg-base-200/60 focus:outline-hidden',
  // A border, not a ring: the global input reset drops focus shadows.
  'border border-transparent eink:focus:border-base-content',
  'disabled:cursor-not-allowed disabled:bg-transparent',
);

interface SourceIndicatorProps {
  source?: string;
}

const SourceIndicator: React.FC<SourceIndicatorProps> = ({ source }) => {
  if (!source) return null;

  const [sourceName, confidence] = source.split('-');
  const confidenceNum = parseInt(confidence!);

  let color = 'text-success';
  if (confidenceNum < 90) color = 'text-warning';
  if (confidenceNum < 70) color = 'text-error';

  return (
    <div className='flex items-center gap-1 pt-1 text-[0.8em]'>
      <MdOutlineInfo aria-hidden className={clsx('h-3 w-3', color)} />
      <span className='capitalize'>
        {sourceName} ({confidence}%)
      </span>
    </div>
  );
};

const fieldButtonStyles = clsx(
  '-me-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-md',
  'hover:bg-base-200 transition-colors duration-150',
  'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
);

interface LockButtonProps {
  isLocked: boolean;
  onToggle: () => void;
  disabled?: boolean;
}

const LockButton: React.FC<LockButtonProps> = ({ isLocked, onToggle, disabled = false }) => {
  return (
    <button
      type='button'
      onClick={onToggle}
      disabled={disabled}
      className={clsx(
        fieldButtonStyles,
        // On: one step deeper, or inverted on e-ink, which forces button colors.
        isLocked && 'bg-base-300 eink:bg-base-content! eink:text-base-100!',
        disabled && 'cursor-not-allowed opacity-50',
      )}
      title={isLocked ? 'Unlock field' : 'Lock field'}
    >
      {isLocked ? <MdLock className='h-4 w-4' /> : <MdLockOpen className='h-4 w-4' />}
    </button>
  );
};

interface FormFieldProps {
  type?: 'input' | 'textarea';
  field: string;
  label: string;
  isNumber?: boolean;
  required?: boolean;
  disabled?: boolean;
  lockable?: boolean;
  fieldSources: Record<string, string>;
  lockedFields: Record<string, boolean>;
  fieldErrors: Record<string, string>;
  onToggleFieldLock: (field: string) => void;
  /** Undo a saved edit; set only for a field that has one. */
  onReset?: () => void;

  value: string;
  onFieldChange: (field: string, value: string) => void;
  placeholder?: string;
  rows?: number;
  className?: string;
}

const FormField: React.FC<FormFieldProps> = ({
  type = 'input',
  field,
  label,
  fieldSources,
  lockedFields,
  fieldErrors,
  isNumber = false,
  required = false,
  lockable = true,
  disabled = false,
  onToggleFieldLock,
  onReset,

  value,
  onFieldChange,
  placeholder,
  rows,
  className,
}) => {
  const _ = useTranslation();
  const id = useId();
  const errorId = `${id}-error`;
  const isLocked = !!lockedFields[field];
  const source = fieldSources[field];
  const error = fieldErrors[field];
  const inputProps = {
    id,
    value,
    placeholder: isLocked ? '' : placeholder,
    disabled: disabled || isLocked,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
    className: clsx(inputStyles, className),
  };

  return (
    <div className='flex flex-col py-2 pe-4'>
      <div className='flex min-h-8 items-center gap-2'>
        <label
          htmlFor={id}
          className='text-base-content/85 line-clamp-1 min-w-0 flex-1 text-[0.85em]'
        >
          {label} {required && '*'}
        </label>
        {onReset && !isLocked && (
          <button
            type='button'
            onClick={onReset}
            className={fieldButtonStyles}
            title={_('Reset {{settings}}', { settings: label })}
            aria-label={_('Reset {{settings}}', { settings: label })}
          >
            <MdRestartAlt className='h-4 w-4' />
          </button>
        )}
        {lockable && <LockButton isLocked={isLocked} onToggle={() => onToggleFieldLock(field)} />}
      </div>
      {type === 'input' ? (
        <input
          type={isNumber ? 'number' : 'text'}
          min={0}
          onChange={(e) => onFieldChange(field, e.target.value)}
          {...inputProps}
        />
      ) : (
        <textarea
          rows={rows || 4}
          onChange={(e) => onFieldChange(field, e.target.value)}
          {...inputProps}
        />
      )}
      {error ? (
        <div className='flex items-center gap-1 pt-1 text-[0.8em]'>
          <MdError aria-hidden className='text-error h-3.5 w-3.5 shrink-0' />
          <span id={errorId}>{error}</span>
        </div>
      ) : (
        <SourceIndicator source={source} />
      )}
    </div>
  );
};

export { FormField, SourceIndicator };
