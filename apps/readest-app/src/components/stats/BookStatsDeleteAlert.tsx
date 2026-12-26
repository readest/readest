import React from 'react';
import Alert from '@/components/Alert';
import ModalPortal from '@/components/ModalPortal';
import { useTranslation } from '@/hooks/useTranslation';
import type { StatisticsDb } from '@/services/statistics/statisticsDb';
import type { StatBook } from '@/types/statistics';
import { eventDispatcher } from '@/utils/event';
import { loadStatsSync, useStatsSynced } from './bookStatsEntries';

interface BookStatsDeleteAlertProps {
  db: StatisticsDb;
  /** One entry, or several checked at once (#7812). */
  books: StatBook[];
  onClose: () => void;
  onDone: () => void;
}

/**
 * Confirms, then deletes books' reading statistics (#7494): on every device
 * when stats sync is on, otherwise on this one.
 */
const BookStatsDeleteAlert: React.FC<BookStatsDeleteAlertProps> = ({
  db,
  books,
  onClose,
  onDone,
}) => {
  const _ = useTranslation();
  const synced = useStatsSynced();

  const handleConfirm = async () => {
    try {
      const { sync, client } = await loadStatsSync(synced);
      await sync.deleteBookStats(db, client, books);
      onDone();
    } catch (err) {
      console.error('Failed to change reading statistics:', err);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Failed to delete reading statistics'),
      });
    }
    onClose();
  };

  const many = books.length > 1;
  let message = _('Its reading time is removed from this device. This can’t be undone.');
  if (many && synced) {
    message = _('Their reading time is removed from all your devices. This can’t be undone.');
  } else if (many) {
    message = _('Their reading time is removed from this device. This can’t be undone.');
  } else if (synced) {
    message = _('Its reading time is removed from all your devices. This can’t be undone.');
  }
  return (
    <ModalPortal>
      <Alert
        title={
          many
            ? _('Delete the reading statistics of {{count}} books?', { count: books.length })
            : _('Delete the reading statistics of “{{title}}”?', { title: books[0]!.title })
        }
        message={message}
        confirmLabel={_('Delete')}
        confirmButtonClassName='btn-error'
        onCancel={onClose}
        onConfirm={handleConfirm}
      />
    </ModalPortal>
  );
};

export default BookStatsDeleteAlert;
