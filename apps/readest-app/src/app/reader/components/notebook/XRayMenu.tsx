import React from 'react';
import { LuRefreshCw, LuTrash2 } from 'react-icons/lu';
import { MdStop } from 'react-icons/md';
import { PiDotsThreeVerticalBold } from 'react-icons/pi';

import Dropdown from '@/components/Dropdown';
import { useDropdownContext } from '@/context/DropdownContext';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useTranslation } from '@/hooks/useTranslation';
import {
  clearBookXRay,
  stopXRayUpdate,
  updateXRay,
  useXRayStore,
} from '@/services/xray/xrayService';
import { useBookXRay } from '../../hooks/useBookXRay';

/**
 * The X-Ray tab's actions in the Notebook's header, once the book has an
 * X-Ray: Update, or Stop while it runs, and Clear. Before, the tab offers
 * Update in its middle.
 */
const XRayMenu: React.FC<{ bookKey: string }> = ({ bookKey }) => {
  const _ = useTranslation();
  const iconSize18 = useResponsiveSize(18);
  const xray = useBookXRay(bookKey);
  const running = useXRayStore((s) => s.updates[bookKey.split('-')[0]!]?.running);
  const dropdown = useDropdownContext();
  if (!xray) return null;
  return (
    <>
      {/* The menu closes on Update: this is where a screen reader hears it run. */}
      <span role='status' className='flex'>
        {running && (
          <>
            <span aria-hidden='true' className='loading loading-spinner loading-xs eink:hidden' />
            <span className='sr-only'>{_('Updating X-Ray…')}</span>
          </>
        )}
      </span>
      <Dropdown
        label={_('More actions')}
        className='dropdown-bottom dropdown-end'
        buttonClassName='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0'
        toggleButton={<PiDotsThreeVerticalBold size={iconSize18} />}
      >
        <Menu
          className='dropdown-content no-triangle z-20 mt-1 shadow-2xl'
          onCancel={() => dropdown?.closeAll()}
        >
          <MenuItem
            label={running ? _('Stop') : _('Update X-Ray')}
            Icon={running ? MdStop : LuRefreshCw}
            transient
            onClick={() => (running ? stopXRayUpdate(bookKey) : void updateXRay(bookKey))}
          />
          <MenuItem
            label={_('Clear X-Ray')}
            Icon={LuTrash2}
            transient
            onClick={() =>
              void clearBookXRay(
                bookKey,
                _('Clear the X-Ray of this book?'),
                _('Clear the X-Ray of this book? Devices that sync Book Data will clear it too.'),
              )
            }
          />
        </Menu>
      </Dropdown>
    </>
  );
};

export default XRayMenu;
