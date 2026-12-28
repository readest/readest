import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PiTextAa } from 'react-icons/pi';
import { useMediaQuery } from 'react-responsive';

import { useDropdownContext } from '@/context/DropdownContext';
import { useReaderStore } from '@/store/readerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { hasVisibleFocus } from '@/utils/tabFocus';
import Button from '@/components/Button';
import Dialog from '@/components/Dialog';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import ModalPortal from '@/components/ModalPortal';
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
  onToggle: (isOpen: boolean) => void;
}

/** The toolbar's Aa button: a menu under it, or a bottom sheet on a phone (#5296). */
const AppearanceToggler: React.FC<AppearanceTogglerProps> = ({ bookKey, onToggle }) => {
  const _ = useTranslation();
  const dropdowns = useDropdownContext();
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  const iconSize20 = useResponsiveSize(20);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const isNarrow = useMediaQuery({ maxWidth: 639 });
  const rootRef = useRef<HTMLDivElement>(null);
  const returnsFocusRef = useRef(false);
  // Whichever is open stays as the window is resized, so it closes the way it opened.
  const isSheet = isSheetOpen || (!isMenuOpen && isNarrow);

  // Once the sheet is gone: a window widened meanwhile has another button by then.
  useLayoutEffect(() => {
    if (isSheetOpen || !returnsFocusRef.current) return;
    returnsFocusRef.current = false;
    setHoveredBookKey(bookKey);
    rootRef.current?.querySelector('button')?.focus();
  }, [isSheetOpen, bookKey, setHoveredBookKey]);

  const openSheet = ({ currentTarget }: React.MouseEvent<HTMLButtonElement>) => {
    // After a tap the focus stays off the hidden button: Space there would open
    // the sheet again instead of turning the page.
    returnsFocusRef.current = hasVisibleFocus(currentTarget);
    // Another toolbar menu can still be open for a keyboard user.
    dropdowns?.closeAll();
    onToggle(false);
    // The page shows the changes, so the bars get out of its way.
    setHoveredBookKey('');
    setIsSheetOpen(true);
  };

  const closeSheet = () => setIsSheetOpen(false);

  if (isSheet) {
    return (
      <div ref={rootRef} className='flex'>
        <Button icon={<PiTextAa size={iconSize20} />} label={_('Appearance')} onClick={openSheet} />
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
                onClose={closeSheet}
              >
                <AppearancePanel bookKey={bookKey} onClose={closeSheet} />
              </Dialog>
            </div>
          </ModalPortal>
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef} className='flex'>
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
    </div>
  );
};

export default AppearanceToggler;
