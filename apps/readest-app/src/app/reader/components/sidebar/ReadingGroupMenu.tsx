import React, { useCallback, useEffect, useState } from 'react';
import { MdCheck } from 'react-icons/md';

import { useAuth } from '@/context/AuthContext';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useTranslation } from '@/hooks/useTranslation';
import { addGroupBook, listGroups } from '@/libs/readingGroups';
import { useBookData } from '@/store/bookDataStore';
import { useGroupNotesStore } from '@/store/groupNotesStore';
import type { ReadingGroup } from '@/types/readingGroup';
import { eventDispatcher } from '@/utils/event';
import { navigateToProfile } from '@/utils/nav';
import MenuItem from '@/components/MenuItem';

/**
 * The book menu's Reading Groups entry: adds the open book to one of the
 * reader's groups, so its members' highlights show up in it.
 */
type ReadingGroupMenuProps = {
  bookKey: string;
  setIsDropdownOpen?: (isOpen: boolean) => void;
};

const ReadingGroupMenu: React.FC<ReadingGroupMenuProps> = (props) => {
  const { user } = useAuth();
  const book = useBookData(props.bookKey)?.book;
  // Groups live on the account, so the entry is only there when signed in.
  if (!user || !book) return null;
  // Keyed by account: another account signed in gets its own groups, and a
  // load started for the previous one can't land in its list.
  return <ReadingGroupMenuItems key={user.id} {...props} book={book} />;
};

const ReadingGroupMenuItems: React.FC<
  ReadingGroupMenuProps & { book: { hash: string; title: string; author: string } }
> = ({ bookKey, setIsDropdownOpen, book }) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const [groups, setGroups] = useState<ReadingGroup[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    listGroups()
      .then((res) => setGroups(res.groups))
      .catch(() => setFailed(true));
  }, []);

  useEffect(load, [load]);

  const addTo = async (group: ReadingGroup) => {
    setIsDropdownOpen?.(false);
    try {
      await addGroupBook(group.id, {
        bookHash: book.hash,
        title: book.title,
        author: book.author || null,
      });
      void useGroupNotesStore.getState().loadGroupNotes(bookKey, book.hash);
      eventDispatcher.dispatch('toast', {
        type: 'success',
        message: _('Added to {{group}}', { group: group.name }),
        timeout: 2000,
      });
    } catch (e) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: e instanceof Error ? e.message : String(e),
        timeout: 3000,
      });
    }
  };

  const manage = () => {
    setIsDropdownOpen?.(false);
    navigateToProfile(router, 'groups');
  };

  return (
    <MenuItem label={_('Reading Groups')} detailsOpen={false} buttonClass='py-2'>
      <ul className='flex flex-col ps-1'>
        {groups?.map((group) => {
          const added = group.books.some((b) => b.bookHash === book.hash);
          return (
            <MenuItem
              key={group.id}
              label={added ? group.name : _('Add to {{group}}', { group: group.name })}
              labelClass='max-w-40'
              Icon={added ? MdCheck : undefined}
              noIcon={!added}
              disabled={added}
              onClick={() => addTo(group)}
            />
          );
        })}
        {failed && (
          <MenuItem label={_('Could not load your groups. Retry')} noIcon onClick={load} />
        )}
        <MenuItem label={_('Manage Reading Groups')} noIcon onClick={manage} />
      </ul>
    </MenuItem>
  );
};

export default ReadingGroupMenu;
