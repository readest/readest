import clsx from 'clsx';
import React from 'react';
import { MdAdd } from 'react-icons/md';

const AddButton: React.FC<{ label: string; onClick: () => void }> = ({ label, onClick }) => (
  <button
    type='button'
    onClick={onClick}
    className={clsx(
      'eink-bordered group flex h-11 items-center justify-center gap-2.5',
      'border-base-200 bg-base-100 rounded-lg border px-4',
      'text-base-content text-sm font-medium',
      'transition-colors duration-150',
      'hover:border-base-300 hover:bg-base-300/40',
      'active:bg-base-200/80',
      'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
    )}
  >
    <span
      className={clsx(
        'eink-inverted',
        'flex h-5 w-5 items-center justify-center rounded-full',
        'bg-base-200 text-base-content/60',
        'transition-colors duration-150',
        'group-hover:bg-base-content group-hover:text-base-100',
      )}
    >
      <MdAdd className='h-3.5 w-3.5' />
    </span>
    <span className='line-clamp-1'>{label}</span>
  </button>
);

export default AddButton;
