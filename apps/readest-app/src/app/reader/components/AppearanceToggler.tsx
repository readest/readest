import React, { useState } from 'react';
import { PiTextAa } from 'react-icons/pi';

import { useReaderStore } from '@/store/readerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import Button from '@/components/Button';
import Dialog from '@/components/Dialog';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import ModalPortal from '@/components/ModalPortal';
import AppearancePanel from './AppearancePanel';

interface AppearanceMenuProps {
  bookKey: string;
  setIsDropdownOpen?: (open: boolean) => void;
}

const AppearanceMenu: React.FC<AppearanceMenuProps> = ({ bookKey, setIsDropdownOpen }) => {
  const close = () => setIsDropdownOpen?.(false);
  return (
    <Menu
      className='appearance-menu dropdown-content dropdown-right no-triangle border-base-300 z-20 mt-2.5 w-80 border! p-0! shadow-2xl'
      onCancel={close}
    >
      <AppearancePanel bookKey={bookKey} onClose={close} />
    </Menu>
  );
};

interface AppearanceTogglerProps {
  bookKey: string;
  onToggle: (isOpen: boolean) => void;
}

/** The toolbar's Aa button: a menu under it, or a bottom sheet on a phone (#5296). */
const AppearanceToggler: React.FC<AppearanceTogglerProps> = ({ bookKey, onToggle }) => {
  const _ = useTranslation();
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  const iconSize20 = useResponsiveSize(20);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  // Whichever is open stays as the window is resized, so it closes the way it opened.
  const isSheet = isSheetOpen || (!isMenuOpen && window.innerWidth < 640);

  if (isSheet) {
    return (
      <>
        <Button
          icon={<PiTextAa size={iconSize20} />}
          label={_('Appearance')}
          onClick={() => {
            // The page shows the changes, so the bars get out of its way.
            setHoveredBookKey('');
            setIsSheetOpen(true);
          }}
        />
        {isSheetOpen && (
          <ModalPortal showOverlay={false}>
            {/* React passes the sheet's focus up through the portal to the toolbar,
                which shows itself on focus. */}
            <div role='none' onFocus={(e) => e.stopPropagation()}>
              <Dialog
                isOpen
                snapHeight={0.65}
                title={_('Appearance')}
                bgClassName='bg-transparent!'
                boxClassName='border-base-300 border-t'
                contentClassName='px-0! my-0!'
                onClose={() => setIsSheetOpen(false)}
              >
                <AppearancePanel bookKey={bookKey} onClose={() => setIsSheetOpen(false)} />
              </Dialog>
            </div>
          </ModalPortal>
        )}
      </>
    );
  }

  return (
    <Dropdown
      label={_('Appearance')}
      containerClassName='h-8'
      className='exclude-title-bar-mousedown dropdown-bottom dropdown-end'
      buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
      toggleButton={<PiTextAa size={iconSize20} />}
      onToggle={(isOpen) => {
        setIsMenuOpen(isOpen);
        onToggle(isOpen);
      }}
    >
      <AppearanceMenu bookKey={bookKey} />
    </Dropdown>
  );
};

export default AppearanceToggler;
