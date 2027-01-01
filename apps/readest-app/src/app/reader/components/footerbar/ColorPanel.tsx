import clsx from 'clsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PiSun } from 'react-icons/pi';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useDeviceControlStore } from '@/store/deviceStore';
import { saveSysSettings } from '@/helpers/settings';
import { customThemeToTheme, themes } from '@/styles/themes';
import { debounce } from '@/utils/debounce';
import Slider from '@/components/Slider';
import { SettingLabel } from '@/components/settings/primitives';
import ThemeModeSelector from '@/components/settings/theme/ThemeModeSelector';
import PageColorSettings from '../PageColorSettings';
import { ANDROID_BOTTOM_INSET, getPanelMaxHeight } from './utils';

const SCREEN_BRIGHTNESS_LIMITS = {
  MIN: 0,
  MAX: 100,
  DEFAULT: 50,
} as const;

interface ColorPanelProps {
  bookKey: string;
  actionTab: string;
  bottomOffset: string;
  forceMobileLayout: boolean;
  // Keeps the panel clear of iPhone Duo's side status strip (#6307).
  insetStyle?: React.CSSProperties;
}

export const ColorPanel: React.FC<ColorPanelProps> = ({
  bookKey,
  actionTab,
  bottomOffset,
  forceMobileLayout,
  insetStyle,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const { getScreenBrightness, setScreenBrightness } = useDeviceControlStore();
  const { themeMode, themeColor, isDarkMode, setThemeMode, setThemeColor } = useThemeStore();

  const customThemes = settings.globalReadSettings?.customThemes;
  const allThemes = useMemo(
    () => themes.concat((customThemes ?? []).map(customThemeToTheme)),
    [customThemes],
  );

  const [screenBrightnessValue, setScreenBrightnessValue] = useState(
    settings.screenBrightness >= 0 ? settings.screenBrightness : SCREEN_BRIGHTNESS_LIMITS.DEFAULT,
  );

  useEffect(() => {
    if (!appService?.isMobileApp) return;
    if (actionTab !== 'color') return;

    getScreenBrightness().then((brightness) => {
      if (brightness >= 0.0 && brightness <= 1.0) {
        const screenBrightness = Math.round(brightness * 100);
        setScreenBrightnessValue(screenBrightness);
      }
    });
  }, [actionTab, appService, getScreenBrightness]);

  // The selected color may be far down the row: bring it to the middle.
  const selectedRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const card = selectedRef.current;
    const row = card?.parentElement;
    if (actionTab !== 'color' || !card || !row) return;
    const cardRect = card.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    row.scrollLeft += cardRect.left + cardRect.width / 2 - (rowRect.left + rowRect.width / 2);
  }, [actionTab]);

  const debouncedSetScreenBrightness = useMemo(
    () =>
      debounce(async (value: number) => {
        if (!settings.autoScreenBrightness) {
          saveSysSettings(envConfig, 'screenBrightness', value);
        }
        await setScreenBrightness(value / 100, settings.autoScreenBrightness);
      }, 100),
    [envConfig, setScreenBrightness, settings.autoScreenBrightness],
  );

  const handleScreenBrightnessChange = useCallback(
    async (value: number) => {
      if (!appService?.isMobileApp) return;

      setScreenBrightnessValue(value);
      debouncedSetScreenBrightness(value);
    },
    [appService, debouncedSetScreenBrightness],
  );

  const bottom = appService?.isAndroidApp ? `calc(${ANDROID_BOTTOM_INSET} + 64px)` : bottomOffset;
  const classes = clsx(
    'footerbar-color-mobile not-eink:bg-base-200 eink:bg-base-100 absolute flex w-full flex-col items-center gap-y-8 px-4 transition-all',
    'eink:border-base-content eink:border-t',
    !forceMobileLayout && 'sm:hidden',
    // Paddings stay constant in both states (the slide is transform-only) so
    // offsetHeight always reports the panel's settled height; the TTS mini
    // player measures it to stack above the expanded panel.
    'pb-4 pt-8',
    actionTab === 'color'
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
      {appService?.hasScreenBrightness && (
        <Slider
          label={_('Screen Brightness')}
          initialValue={screenBrightnessValue}
          bubbleLabel={`${screenBrightnessValue}`}
          minIcon={<PiSun size={16} />}
          maxIcon={<PiSun size={24} />}
          onChange={handleScreenBrightnessChange}
          min={SCREEN_BRIGHTNESS_LIMITS.MIN}
          max={SCREEN_BRIGHTNESS_LIMITS.MAX}
          valueToPosition={(value: number, min: number, max: number): number => {
            if (value <= min) return 0;
            if (value >= max) return 100;
            // Use exponential mapping: position = 100 * ((value/max)^0.5)
            const normalized = value / max;
            const position = Math.pow(normalized, 0.5) * 100;
            return position;
          }}
          positionToValue={(position: number, min: number, max: number): number => {
            if (position <= 0) return min;
            if (position >= 100) return max;
            // Inverse of the above: value = max * (position/100)^2
            const normalized = position / 100;
            const value = Math.pow(normalized, 2) * max;
            return Math.max(min, Math.min(max, value));
          }}
        />
      )}

      <div className='settings-content w-full'>
        <div className='-mx-2 pb-2'>
          <ThemeModeSelector
            themeMode={themeMode}
            onThemeModeChange={setThemeMode}
            hasAmbientLightSensor={!!appService?.hasAmbientLightSensor}
            trackClassName='bg-base-300/40'
          />
        </div>
        <div className='flex items-center justify-between p-2'>
          <SettingLabel>{_('Color')}</SettingLabel>
        </div>
        <div
          className='flex gap-3 overflow-x-auto p-2'
          style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        >
          {allThemes.map(({ name, label, colors }) => (
            <button
              key={name}
              ref={themeColor === name ? selectedRef : null}
              onClick={() => setThemeColor(name)}
              className={clsx(
                'flex shrink-0 flex-col items-center justify-center rounded-lg p-3 transition-all',
                'eink:border-base-content eink:border h-[40px] min-w-[80px]',
                themeColor === name
                  ? 'ring-primary eink:ring-base-content ring-offset-base-200 ring-2 ring-offset-2'
                  : 'hover:opacity-80',
              )}
              style={{
                backgroundColor: isDarkMode ? colors.dark['base-100'] : colors.light['base-100'],
                color: isDarkMode ? colors.dark['base-content'] : colors.light['base-content'],
              }}
            >
              <span className='text-xs font-medium'>{_(label)}</span>
            </button>
          ))}
        </div>
        <PageColorSettings bookKey={bookKey} className='px-2 pt-2' />
      </div>
    </div>
  );
};
