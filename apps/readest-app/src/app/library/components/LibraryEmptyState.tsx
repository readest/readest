import * as React from 'react';
import clsx from 'clsx';
import { MdChevronRight } from 'react-icons/md';
import { PiBooks } from 'react-icons/pi';

import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useAppRouter } from '@/hooks/useAppRouter';
import { navigateToLogin } from '@/utils/nav';
import LibraryImportButton from './LibraryImportButton';

interface LibraryEmptyStateProps {
  onImport: (anchor: HTMLElement) => void;
}

const LibraryEmptyState: React.FC<LibraryEmptyStateProps> = ({ onImport }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { user } = useAuth();
  const router = useAppRouter();
  const isMobile = appService?.isMobile ?? false;

  return (
    <div className='hero-content text-neutral-content text-center'>
      <div className='flex max-w-md flex-col items-center'>
        <PiBooks aria-hidden className='text-base-content/60 mb-10 size-16' />
        <h1 className='mb-5 text-balance text-4xl font-semibold leading-tight tracking-tight'>
          {_('Start your library')}
        </h1>
        <p className='text-base-content/70 mb-12 text-pretty text-base leading-relaxed'>
          {isMobile
            ? _('Pick a book from your device to add it to your library.')
            : _('Drop a book anywhere on this window, or pick one from your computer.')}
        </p>
        <div className='flex w-full max-w-xs flex-col gap-3'>
          <LibraryImportButton onImport={onImport} primary />
          {/* TODO: add a 'Browse free catalogs' secondary action that opens the
              OPDS dialog (handleShowOPDSDialog) once we settle on placement. */}
          {!user && (
            <button
              type='button'
              className={clsx(
                'text-base-content min-h-11 text-balance rounded-lg px-4 py-2 text-sm font-medium',
                'hover:bg-base-300/50 transition-colors duration-150',
                'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
              )}
              onClick={() => navigateToLogin(router)}
            >
              {_('Sign in to sync your library')}
              <MdChevronRight
                aria-hidden
                className='text-base-content/60 inline size-4.5 align-[-0.3em] rtl:-scale-x-100'
              />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default LibraryEmptyState;
