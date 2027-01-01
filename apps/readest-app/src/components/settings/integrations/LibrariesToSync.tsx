import React, { useEffect, useState } from 'react';
import { MdCloudSync } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { BoxedList, SectionTitle, SettingsSwitchRow } from '../primitives';

interface ServerLibrary {
  id: number;
  name: string;
}

interface LibrariesToSyncProps {
  loadLibraries: () => Promise<ServerLibrary[]>;
  /** Unset means all of them. */
  selectedIds?: number[];
  lastSyncedAt?: number;
  onSelect: (libraryIds: number[]) => void;
  onSyncNow: () => void;
}

/** The libraries of a book server, with a switch for each to list it on the bookshelf. */
const LibrariesToSync: React.FC<LibrariesToSyncProps> = ({
  loadLibraries,
  selectedIds,
  lastSyncedAt,
  onSelect,
  onSyncNow,
}) => {
  const _ = useTranslation();
  const [libraries, setLibraries] = useState<ServerLibrary[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadLibraries()
      .then((loaded) => {
        if (!cancelled) setLibraries(loaded);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = selectedIds ?? libraries?.map((library) => library.id) ?? [];

  return (
    <div className='space-y-2'>
      <div className='flex items-center justify-between'>
        <SectionTitle>{_('Libraries to Sync')}</SectionTitle>
        <button
          type='button'
          onClick={onSyncNow}
          className='btn btn-ghost btn-sm h-8 min-h-8 gap-1.5'
        >
          <MdCloudSync className='h-4 w-4' />
          {_('Sync Now')}
        </button>
      </div>
      <p className='text-base-content/65 px-4 text-[0.85em]'>
        {lastSyncedAt
          ? _('Last synced {{time}}', { time: new Date(lastSyncedAt).toLocaleString() })
          : _('Never synced')}
      </p>
      {failed ? (
        <p className='text-error px-4 text-[0.85em]'>
          {_('Failed to load libraries from the server.')}
        </p>
      ) : libraries === null ? (
        <div className='flex justify-center py-4'>
          <span className='loading loading-spinner loading-sm' />
        </div>
      ) : libraries.length === 0 ? (
        <p className='text-base-content/65 px-4 text-[0.85em]'>
          {_('No book libraries found on this server.')}
        </p>
      ) : (
        <BoxedList>
          {libraries.map(({ id, name }) => (
            <SettingsSwitchRow
              key={id}
              label={name}
              checked={selected.includes(id)}
              onChange={() =>
                onSelect(
                  selected.includes(id)
                    ? selected.filter((other) => other !== id)
                    : [...selected, id],
                )
              }
            />
          ))}
        </BoxedList>
      )}
    </div>
  );
};

export default LibrariesToSync;
