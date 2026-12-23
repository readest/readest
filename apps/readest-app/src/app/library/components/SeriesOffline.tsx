import { useEffect, useState } from 'react';
import { MdOutlineDownloadForOffline } from 'react-icons/md';
import Dialog from '@/components/Dialog';
import { BoxedList, SettingsRow, SettingsSelect } from '@/components/settings/primitives';
import { useEnv } from '@/context/EnvContext';
import { saveSysSettings } from '@/helpers/settings';
import { canKeepOffline } from '@/hooks/useKeepOffline';
import { useTranslation } from '@/hooks/useTranslation';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import { formatBytes } from '@/utils/book';
import { isMetered } from '@/utils/network';
import { canRemoveFromDeviceOnly } from '../utils/libraryUtils';

interface SeriesOfflineProps {
  series: string;
  books: Book[];
  onRemoveCopies: (books: Book[]) => Promise<void>;
}

/** The button and sheet that decide which books of a series stay on this device. */
export default function SeriesOffline({ series, books, onRemoveCopies }: SeriesOfflineProps) {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const keepOffline = useSettingsStore((state) => state.settings.keepOffline);
  const [isOpen, setIsOpen] = useState(false);
  const [size, setSize] = useState(0);
  const status = getBookshelfField('status')!;
  const finished = books.filter(
    (book) =>
      status.read(book) === 'finished' && !!book.downloadedAt && canRemoveFromDeviceOnly(book),
  );
  const finishedHashes = finished.map((book) => book.hash).join();

  useEffect(() => {
    if (!isOpen || !appService) return;
    let stale = false;
    setSize(0);
    void Promise.all(
      finished.map((book) => appService.getBookFileSize(book).catch(() => null)),
    ).then((sizes) => {
      if (!stale) setSize(sizes.reduce<number>((sum, bytes) => sum + (bytes ?? 0), 0));
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, appService, finishedHashes]);

  const canKeep = books.some(canKeepOffline);
  if (!canKeep && !finished.length) return null;

  const keep = (count: number) => {
    const { [series]: _previous, ...others } = keepOffline ?? {};
    void saveSysSettings(envConfig, 'keepOffline', count ? { ...others, [series]: count } : others);
  };

  const remove = async () => {
    if (await appService?.ask(_('Remove finished books from this device?')))
      await onRemoveCopies(finished);
  };

  return (
    // Without a Continue button after it, the icon ends where the covers do.
    <div className='shrink-0 last:-me-3'>
      <button
        type='button'
        onClick={() => setIsOpen(true)}
        className='btn btn-ghost btn-circle h-11 min-h-11 w-11 shrink-0'
        aria-label={_('Offline')}
        title={_('Offline')}
      >
        <MdOutlineDownloadForOffline className='size-6' aria-hidden />
      </button>
      <Dialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title={_('Offline')}
        boxClassName='h-auto! max-h-[85%]! sm:w-[480px]!'
      >
        <div className='flex flex-col gap-4 pt-2 pb-6'>
          {canKeep && (
            <BoxedList>
              <SettingsRow
                label={_('Keep next unread')}
                description={
                  isMetered() ? _('Waits for Wi-Fi') : _('Downloads the next ones as you finish')
                }
              >
                <SettingsSelect
                  ariaLabel={_('Keep next unread')}
                  value={String(keepOffline?.[series] ?? 0)}
                  onChange={(e) => keep(Number(e.target.value))}
                  options={[
                    { value: '0', label: _('Off') },
                    ...['3', '5', '10'].map((value) => ({ value, label: value })),
                  ]}
                />
              </SettingsRow>
            </BoxedList>
          )}
          {finished.length > 0 && (
            <BoxedList
              description={_(
                'Your progress, notes and bookmarks stay. Only books saved in the cloud are removed, so you can download them again.',
              )}
            >
              <SettingsRow
                label={_('Finished')}
                description={[
                  _('{{number}} on this device', { number: finished.length }),
                  formatBytes(size),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              >
                <button
                  type='button'
                  className='btn btn-ghost btn-sm eink-bordered'
                  onClick={() => void remove()}
                >
                  {_('Remove')}
                </button>
              </SettingsRow>
            </BoxedList>
          )}
        </div>
      </Dialog>
    </div>
  );
}
