'use client';

import clsx from 'clsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  IoBookOutline,
  IoCopyOutline,
  IoMailOutline,
  IoPencilOutline,
  IoTrashOutline,
} from 'react-icons/io5';
import { PiUsersThree } from 'react-icons/pi';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import {
  acceptGroupInvite,
  createGroup,
  createGroupInvite,
  declineGroupInvite,
  deleteGroup,
  extractInviteToken,
  GroupApiError,
  listGroups,
  removeGroupBook,
  removeGroupMember,
  renameGroup,
  revokeGroupInvite,
} from '@/libs/readingGroups';
import type { PendingGroupInvite, ReadingGroup } from '@/types/readingGroup';
import {
  GROUP_MAX_BOOKS,
  GROUP_MAX_MEMBERS,
  GROUP_MAX_PENDING_INVITES,
  GROUP_MAX_PER_USER,
} from '@/services/constants';

const buttonClass =
  'bg-base-300 hover:bg-base-content/15 text-base-content border-base-content/10 eink-bordered rounded-lg border px-4 py-2 text-sm font-medium transition-colors duration-150 disabled:opacity-50';
const primaryButtonClass = 'btn btn-contrast btn-sm';
const inputClass = 'input input-bordered input-sm eink-bordered min-w-0 flex-1';
const iconButtonClass = 'btn btn-ghost btn-sm btn-square';

const GroupCard: React.FC<{
  group: ReadingGroup;
  userId: string;
  run: (action: () => Promise<unknown>, done?: string) => Promise<boolean>;
}> = ({ group, userId, run }) => {
  const _ = useTranslation();
  const isOwner = group.role === 'owner';
  const [email, setEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      eventDispatcher.dispatch('toast', {
        type: 'success',
        message: _('Link copied'),
        timeout: 2000,
      });
    } catch {
      eventDispatcher.dispatch('toast', { type: 'error', message: url, timeout: 6000 });
    }
  };

  // The new link lands in the list below with its own Copy button: copying
  // here, after the request, would lose the click Safari requires for it.
  const createLink = () => run(() => createGroupInvite(group.id), _('Invite link created'));

  const inviteByEmail = async () => {
    if (inviting) return;
    setInviting(true);
    try {
      const ok = await run(() => createGroupInvite(group.id, email.trim()), _('Invite sent'));
      if (ok) setEmail('');
    } finally {
      setInviting(false);
    }
  };

  const rename = async () => {
    const name = newName?.trim();
    if (!name || name === group.name) return setNewName(null);
    if (await run(() => renameGroup(group.id, name))) setNewName(null);
  };

  return (
    <li className='border-base-300 eink-bordered rounded-2xl border p-4'>
      <div className='flex items-center justify-between gap-2'>
        <div className='min-w-0 flex-1'>
          {newName !== null ? (
            <form
              className='flex gap-2'
              onSubmit={(e) => {
                e.preventDefault();
                void rename();
              }}
            >
              <input
                className={inputClass}
                aria-label={_('Group name')}
                maxLength={100}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setNewName(null)}
                autoFocus
              />
              <button type='submit' className={primaryButtonClass} disabled={!newName.trim()}>
                {_('Save')}
              </button>
              <button
                type='button'
                className='btn btn-ghost btn-sm'
                onClick={() => setNewName(null)}
              >
                {_('Cancel')}
              </button>
            </form>
          ) : (
            <div className='flex min-w-0 items-center gap-1'>
              <div className='text-base-content truncate font-semibold'>{group.name}</div>
              {isOwner && (
                <button
                  type='button'
                  className='btn btn-ghost btn-xs btn-square'
                  aria-label={_('Rename group')}
                  title={_('Rename group')}
                  onClick={() => setNewName(group.name)}
                >
                  <IoPencilOutline aria-hidden='true' />
                </button>
              )}
            </div>
          )}
          <div className='text-base-content/60 text-xs'>
            {isOwner ? _('You own this group') : _('Member')} ·{' '}
            {_('{{count}} members', { count: group.members.length })}
          </div>
        </div>
        {isOwner ? (
          <button
            type='button'
            className={clsx(buttonClass, confirmDelete && 'text-error')}
            onClick={() =>
              confirmDelete
                ? run(() => deleteGroup(group.id), _('Group deleted'))
                : setConfirmDelete(true)
            }
            onBlur={() => setConfirmDelete(false)}
          >
            {confirmDelete ? _('Confirm delete') : _('Delete group')}
          </button>
        ) : (
          <button
            type='button'
            className={buttonClass}
            onClick={() => run(() => removeGroupMember(group.id, userId), _('You left the group'))}
          >
            {_('Leave')}
          </button>
        )}
      </div>

      <h4 className='text-base-content/70 mt-4 text-xs font-semibold uppercase'>{_('Books')}</h4>
      {group.books.length ? (
        <ul className='mt-1 flex flex-col'>
          {group.books.map((book) => (
            <li key={book.bookHash} className='flex items-center gap-2 py-1'>
              <IoBookOutline className='text-base-content/50 shrink-0' aria-hidden='true' />
              <span className='min-w-0 flex-1 truncate text-sm'>
                {book.title}
                {book.author && <span className='text-base-content/60'> · {book.author}</span>}
              </span>
              {(isOwner || book.addedBy === userId) && (
                <button
                  type='button'
                  className={iconButtonClass}
                  aria-label={_('Remove book')}
                  title={_('Remove book')}
                  onClick={() => run(() => removeGroupBook(group.id, book.bookHash))}
                >
                  <IoTrashOutline aria-hidden='true' />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className='text-base-content/60 mt-1 text-sm'>
          {_('Open a book and add it from Reading Groups in the book menu.')}
        </p>
      )}

      <h4 className='text-base-content/70 mt-4 text-xs font-semibold uppercase'>{_('Members')}</h4>
      <ul className='mt-1 flex flex-col'>
        {group.members.map((member) => (
          <li key={member.userId} className='flex items-center gap-2 py-1'>
            <span className='min-w-0 flex-1 truncate text-sm'>
              {member.displayName}
              {member.role === 'owner' && (
                <span className='text-base-content/60'> · {_('Owner')}</span>
              )}
              {member.userId === userId && (
                <span className='text-base-content/60'> · {_('You')}</span>
              )}
            </span>
            {isOwner && member.role !== 'owner' && (
              <button
                type='button'
                className={iconButtonClass}
                aria-label={_('Remove member')}
                title={_('Remove member')}
                onClick={() => run(() => removeGroupMember(group.id, member.userId))}
              >
                <IoTrashOutline aria-hidden='true' />
              </button>
            )}
          </li>
        ))}
      </ul>

      {isOwner && (
        <>
          <h4 className='text-base-content/70 mt-4 text-xs font-semibold uppercase'>
            {_('Invite')}
          </h4>
          <div className='mt-2 flex flex-wrap gap-2'>
            <button type='button' className={buttonClass} onClick={createLink}>
              {_('Create invite link')}
            </button>
          </div>
          <form
            className='mt-2 flex gap-2'
            onSubmit={(e) => {
              e.preventDefault();
              if (email.trim()) void inviteByEmail();
            }}
          >
            <input
              type='email'
              className={inputClass}
              placeholder={_('Email address')}
              aria-label={_('Invite by email')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <button
              type='submit'
              className={primaryButtonClass}
              disabled={!email.trim() || inviting}
            >
              {_('Invite')}
            </button>
          </form>
          {group.invites.length > 0 && (
            <ul className='mt-2 flex flex-col'>
              {group.invites.map((invite) => (
                <li key={invite.id} className='flex items-center gap-2 py-1'>
                  {invite.email ? (
                    <IoMailOutline className='text-base-content/50 shrink-0' aria-hidden='true' />
                  ) : (
                    <IoCopyOutline className='text-base-content/50 shrink-0' aria-hidden='true' />
                  )}
                  <span className='min-w-0 flex-1 truncate text-sm'>
                    {invite.email ?? invite.url}
                  </span>
                  <button
                    type='button'
                    className={iconButtonClass}
                    aria-label={_('Copy link')}
                    title={_('Copy link')}
                    onClick={() => copy(invite.url)}
                  >
                    <IoCopyOutline aria-hidden='true' />
                  </button>
                  <button
                    type='button'
                    className={iconButtonClass}
                    aria-label={_('Revoke invite')}
                    title={_('Revoke invite')}
                    onClick={() => run(() => revokeGroupInvite(group.id, invite.id))}
                  >
                    <IoTrashOutline aria-hidden='true' />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </li>
  );
};

/**
 * Account page section for reading groups: the reader's groups, the invites
 * addressed to their email, and joining by a pasted invite link.
 */
type ReadingGroupsSectionProps = { userId: string; initialInvite?: string };

const ReadingGroups: React.FC<ReadingGroupsSectionProps> = ({ userId, initialInvite }) => {
  const _ = useTranslation();
  const [groups, setGroups] = useState<ReadingGroup[]>([]);
  const [pending, setPending] = useState<PendingGroupInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [inviteInput, setInviteInput] = useState(initialInvite ?? '');
  const [retrying, setRetrying] = useState(false);

  const errorMessage = useCallback(
    (e: unknown) => {
      if (e instanceof GroupApiError) {
        switch (e.code) {
          case 'email_mismatch':
            return _('This invite was sent to another email address.');
          case 'expired':
            return _('This invite has expired.');
          case 'revoked':
          case 'used':
          case 'not_found':
            return _('This invite is no longer valid.');
          case 'group_limit':
            return _('You can be in at most {{limit}} groups.', { limit: GROUP_MAX_PER_USER });
          case 'member_limit':
            return _('A group can have at most {{limit}} members.', { limit: GROUP_MAX_MEMBERS });
          case 'book_limit':
            return _('A group can read at most {{limit}} books.', { limit: GROUP_MAX_BOOKS });
          case 'invite_limit':
            return _('A group can have at most {{limit}} pending invites.', {
              limit: GROUP_MAX_PENDING_INVITES,
            });
          case 'invalid_email':
            return _('Enter a valid email address.');
          case 'invalid_name':
            return _('Enter a group name.');
          case 'not_owner':
            return _('Only the group owner can do this.');
          case 'owner_cannot_leave':
            return _('The owner can’t leave the group. Delete it instead.');
        }
      }
      return _('An error occurred');
    },
    [_],
  );

  // Only the latest reload applies, so an earlier one can't bring back a deleted group.
  const reloadSeq = useRef(0);
  const reload = useCallback(async () => {
    const seq = ++reloadSeq.current;
    try {
      const res = await listGroups();
      if (seq !== reloadSeq.current) return;
      setGroups(res.groups);
      setPending(res.pendingInvites);
      setError(null);
    } catch (e) {
      if (seq !== reloadSeq.current) return;
      setError(errorMessage(e));
    } finally {
      if (seq === reloadSeq.current) setLoading(false);
    }
  }, [errorMessage]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = useCallback(
    async (action: () => Promise<unknown>, done?: string) => {
      try {
        await action();
        if (done)
          eventDispatcher.dispatch('toast', { type: 'success', message: done, timeout: 2000 });
        await reload();
        return true;
      } catch (e) {
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: errorMessage(e),
          timeout: 3000,
        });
        return false;
      }
    },
    [reload, errorMessage],
  );

  const join = async () => {
    const token = extractInviteToken(inviteInput);
    if (!token) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Paste an invite link from a group owner.'),
        timeout: 3000,
      });
      return;
    }
    if (await run(() => acceptGroupInvite(token), _('You joined the group'))) setInviteInput('');
  };

  return (
    <section>
      <h3 className='text-base-content flex items-center gap-2 text-lg font-semibold'>
        <PiUsersThree aria-hidden='true' />
        {_('Reading Groups')}
      </h3>
      <p className='text-base-content/70 mt-1 text-sm'>
        {_(
          'Read books together: members see each other’s highlights and notes in the books the group reads. A note you hide from the group stays yours.',
        )}
      </p>

      {pending.length > 0 && (
        <ul className='mt-4 flex flex-col gap-2'>
          {pending.map((invite) => (
            <li
              key={invite.token}
              className='bg-base-200 eink-bordered flex flex-wrap items-center gap-2 rounded-2xl p-3'
            >
              <span className='min-w-0 flex-1 text-sm'>
                {invite.ownerName
                  ? _('{{owner}} invited you to {{group}}', {
                      owner: invite.ownerName,
                      group: invite.groupName,
                    })
                  : _('You were invited to {{group}}', { group: invite.groupName })}
              </span>
              <button
                type='button'
                className='btn btn-contrast btn-sm'
                onClick={() =>
                  run(() => acceptGroupInvite(invite.token), _('You joined the group'))
                }
              >
                {_('Join')}
              </button>
              <button
                type='button'
                className='btn btn-ghost btn-sm'
                onClick={() => run(() => declineGroupInvite(invite.token))}
              >
                {_('Decline')}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className='mt-4 flex flex-col gap-2 sm:flex-row'>
        <form
          className='flex flex-1 gap-2'
          onSubmit={(e) => {
            e.preventDefault();
            if (!newName.trim() || creating) return;
            setCreating(true);
            void run(() => createGroup(newName.trim()), _('Group created'))
              .then((ok) => ok && setNewName(''))
              .finally(() => setCreating(false));
          }}
        >
          <input
            className={inputClass}
            placeholder={_('New group name')}
            aria-label={_('New group name')}
            maxLength={100}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button
            type='submit'
            className={primaryButtonClass}
            disabled={!newName.trim() || creating}
          >
            {_('Create')}
          </button>
        </form>
        <form
          className='flex flex-1 gap-2'
          onSubmit={(e) => {
            e.preventDefault();
            void join();
          }}
        >
          <input
            className={inputClass}
            placeholder={_('Paste an invite link')}
            aria-label={_('Invite link')}
            value={inviteInput}
            onChange={(e) => setInviteInput(e.target.value)}
          />
          <button type='submit' className={primaryButtonClass} disabled={!inviteInput.trim()}>
            {_('Join')}
          </button>
        </form>
      </div>

      {loading ? (
        <div className='bg-base-200 mt-4 h-24 w-full animate-pulse rounded-2xl' />
      ) : error ? (
        <div className='mt-4 flex items-center gap-2'>
          <p className='text-error min-w-0 flex-1 text-sm'>{error}</p>
          <button
            type='button'
            className={buttonClass}
            disabled={retrying}
            onClick={() => {
              setRetrying(true);
              void reload().finally(() => setRetrying(false));
            }}
          >
            {_('Retry')}
          </button>
        </div>
      ) : groups.length ? (
        <ul className='mt-4 flex flex-col gap-3'>
          {groups.map((group) => (
            <GroupCard key={group.id} group={group} userId={userId} run={run} />
          ))}
        </ul>
      ) : (
        <p className='text-base-content/60 mt-6 text-center text-sm'>
          {_('You are not in any reading group yet.')}
        </p>
      )}
    </section>
  );
};

// Keyed by account: another account signed in starts from an empty list, so
// the previous account's groups never show under it.
const ReadingGroupsSection: React.FC<ReadingGroupsSectionProps> = (props) => (
  <ReadingGroups key={props.userId} {...props} />
);

export default ReadingGroupsSection;
