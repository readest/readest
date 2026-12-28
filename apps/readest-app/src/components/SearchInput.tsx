import React, { useRef } from 'react';
import { IoMdCloseCircle } from 'react-icons/io';
import { useTranslation } from '@/hooks/useTranslation';

interface SearchInputProps
  extends Omit<React.ComponentProps<'input'>, 'type' | 'value' | 'onChange' | 'ref'> {
  value: string;
  onChange: (value: string) => void;
  /** An icon before the text. */
  icon?: React.ReactNode;
}

/**
 * A search field with the app's own clear button in place of the browser's, a
 * blue cross in Chromium. `className` is for the frame around the two.
 */
const SearchInput: React.FC<SearchInputProps> = ({
  value,
  onChange,
  icon,
  className,
  ...props
}) => {
  const _ = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <label className={className}>
      {icon}
      <input
        {...props}
        ref={inputRef}
        type='search'
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className='min-w-0 flex-1 [&::-webkit-search-cancel-button]:hidden'
      />
      {value && (
        <button
          type='button'
          aria-label={_('Clear search')}
          onClick={() => {
            // Before the button is gone, or the focus goes with it.
            inputRef.current?.focus();
            onChange('');
          }}
          className='-me-2 flex w-8 shrink-0 items-center justify-center self-stretch'
        >
          <IoMdCloseCircle className='text-base-content/60 h-4 w-4' />
        </button>
      )}
    </label>
  );
};

export default SearchInput;
