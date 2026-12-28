import React, { useEffect, useState } from 'react';
import { PiTextAa } from 'react-icons/pi';

import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import AppearancePanel from './AppearancePanel';

interface AppearanceMenuProps {
  bookKey: string;
  onShownChange: (isShown: boolean) => void;
  setIsDropdownOpen?: (open: boolean) => void;
}

const AppearanceMenu: React.FC<AppearanceMenuProps> = ({
  bookKey,
  onShownChange,
  setIsDropdownOpen,
}) => {
  const close = () => setIsDropdownOpen?.(false);
  // Another toolbar menu opening closes this one without the Dropdown's onToggle.
  useEffect(() => {
    onShownChange(true);
    return () => onShownChange(false);
  }, [onShownChange]);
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
  /** The phone footer is in use: its Color and Font & Layout panels have these settings. */
  hasFooterPanels: boolean;
  onToggle: (isOpen: boolean) => void;
}

/** The toolbar's Aa button and the menu under it (#5296). */
const AppearanceToggler: React.FC<AppearanceTogglerProps> = ({
  bookKey,
  hasFooterPanels,
  onToggle,
}) => {
  const _ = useTranslation();
  const iconSize20 = useResponsiveSize(20);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  // An open menu stays as a tablet is turned: the toolbar waits for it to close.
  if (hasFooterPanels && !isMenuOpen) return null;

  return (
    <Dropdown
      label={_('Appearance')}
      containerClassName='h-8'
      className='exclude-title-bar-mousedown dropdown-bottom dropdown-end'
      buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
      toggleButton={<PiTextAa size={iconSize20} />}
      onToggle={onToggle}
    >
      <AppearanceMenu bookKey={bookKey} onShownChange={setIsMenuOpen} />
    </Dropdown>
  );
};

export default AppearanceToggler;
