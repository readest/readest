import clsx from 'clsx';
import React from 'react';
import { PiGear } from 'react-icons/pi';

import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookData } from '@/store/bookDataStore';
import { useTranslation } from '@/hooks/useTranslation';
import { customThemeToTheme, themes } from '@/styles/themes';
import ThemeModeSelector from '@/components/settings/theme/ThemeModeSelector';
import PageColorSettings from './PageColorSettings';
import TextSettings from './TextSettings';

interface AppearancePanelProps {
  bookKey: string;
  onClose: () => void;
}

/** The theme and text settings a reader changes with the page in view (#5296). */
const AppearancePanel: React.FC<AppearancePanelProps> = ({ bookKey, onClose }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { themeMode, themeColor, isDarkMode, setThemeMode, setThemeColor } = useThemeStore();
  const { settings, setSettingsDialogBookKey, setSettingsDialogOpen, setRequestedPanel } =
    useSettingsStore();
  const isFixedLayout = !!useBookData(bookKey)?.isFixedLayout;

  const allThemes = themes.concat(
    (settings.globalReadSettings.customThemes ?? []).map(customThemeToTheme),
  );

  const handleOpenSettings = () => {
    onClose();
    setSettingsDialogBookKey(bookKey);
    setRequestedPanel(isFixedLayout ? 'Theme' : 'Font');
    setSettingsDialogOpen(true);
  };

  return (
    <div className='flex flex-col gap-3 py-3'>
      <ThemeModeSelector
        themeMode={themeMode}
        onThemeModeChange={setThemeMode}
        hasAmbientLightSensor={!!appService?.hasAmbientLightSensor}
      />
      <div role='radiogroup' aria-label={_('Theme Color')} className='grid grid-cols-4 gap-2 px-4'>
        {allThemes.map(({ name, label, colors }) => {
          const palette = isDarkMode ? colors.dark : colors.light;
          const selected = themeColor === name;
          return (
            <label
              key={name}
              className={clsx(
                'relative flex h-14 flex-col items-center justify-center rounded-lg px-1',
                'has-focus-visible:ring-base-content/15 has-focus-visible:ring-2',
                selected
                  ? 'border-2 border-current'
                  : 'border-base-300 eink:border-base-content border',
              )}
              style={{ backgroundColor: palette['base-100'], color: palette['base-content'] }}
            >
              {/* On iOS 18 the insets alone leave it at 16px. */}
              <input
                type='radio'
                name='appearance-theme-color'
                checked={selected}
                onChange={() => setThemeColor(name)}
                className='absolute inset-0 size-full cursor-pointer appearance-none opacity-0'
              />
              <span aria-hidden='true' className='font-serif text-lg leading-6'>
                Aa
              </span>
              <span dir='auto' className='max-w-full truncate text-xs'>
                {_(label)}
              </span>
            </label>
          );
        })}
      </div>
      <PageColorSettings bookKey={bookKey} className='px-4' />
      {!isFixedLayout && (
        <div className='flex flex-col gap-4 px-4'>
          {/* The phone's panel has no such ring: on iOS it stays after a font is picked. */}
          <TextSettings
            bookKey={bookKey}
            fontRowClassName='has-focus-visible:ring-base-content/15 rounded-md has-focus-visible:ring-2'
          />
        </div>
      )}
      <hr aria-hidden='true' className='border-base-300 mx-4 my-0' />
      <button
        type='button'
        className='btn btn-ghost btn-sm mx-2 h-8 min-h-8 gap-1.5 self-end px-2 font-normal'
        onClick={handleOpenSettings}
      >
        <PiGear size={16} />
        {_('More Settings')}
      </button>
    </div>
  );
};

export default AppearancePanel;
