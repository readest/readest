import clsx from 'clsx';
import React, { useCallback } from 'react';
import { PiGear } from 'react-icons/pi';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookData } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import TextSettings from '../TextSettings';
import { ANDROID_BOTTOM_INSET, getPanelMaxHeight } from './utils';

interface FontLayoutPanelProps {
  bookKey: string;
  actionTab: string;
  bottomOffset: string;
  forceMobileLayout: boolean;
  // Keeps the panel clear of iPhone Duo's side status strip (#6307).
  insetStyle?: React.CSSProperties;
}

export const FontLayoutPanel: React.FC<FontLayoutPanelProps> = ({
  bookKey,
  actionTab,
  bottomOffset,
  forceMobileLayout,
  insetStyle,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  const isFixedLayout = !!useBookData(bookKey)?.isFixedLayout;
  const { setSettingsDialogBookKey, setSettingsDialogOpen, setRequestedPanel } = useSettingsStore();

  const handleOpenSettings = useCallback(() => {
    setHoveredBookKey('');
    setSettingsDialogBookKey(bookKey);
    setRequestedPanel('Font');
    setSettingsDialogOpen(true);
  }, [
    bookKey,
    setHoveredBookKey,
    setSettingsDialogBookKey,
    setRequestedPanel,
    setSettingsDialogOpen,
  ]);

  const bottom = appService?.isAndroidApp ? `calc(${ANDROID_BOTTOM_INSET} + 64px)` : bottomOffset;
  const classes = clsx(
    'footerbar-font-mobile not-eink:bg-base-200 eink:bg-base-100 absolute flex w-full flex-col items-center gap-y-3 px-4 transition-all',
    'eink:border-base-content eink:border-t',
    !forceMobileLayout && 'sm:hidden',
    // Paddings stay constant in both states (the slide is transform-only) so
    // offsetHeight always reports the panel's settled height; the TTS mini
    // player measures it to stack above the expanded panel.
    'pb-4 pt-4',
    actionTab === 'font'
      ? 'pointer-events-auto translate-y-0 overflow-y-auto ease-out'
      : 'pointer-events-none invisible translate-y-full overflow-hidden ease-in',
  );

  return (
    <div
      className={classes}
      style={{
        bottom,
        maxHeight: getPanelMaxHeight(bottom),
        ...insetStyle,
      }}
    >
      {!isFixedLayout && (
        // The step buttons' own base-200 is the panel's color.
        <div className='settings-content grid w-full gap-x-8 gap-y-3 [--btn-color:var(--color-base-300)] sm:grid-cols-2'>
          <TextSettings bookKey={bookKey} />
        </div>
      )}
      {/* `self-end` follows `dir`, so it mirrors in RTL. */}
      <button
        type='button'
        className='btn btn-ghost btn-sm text-base-content/70 h-8 min-h-8 gap-1.5 self-end px-2 font-normal'
        onClick={handleOpenSettings}
      >
        <PiGear size={16} />
        {_('More Settings')}
      </button>
    </div>
  );
};
