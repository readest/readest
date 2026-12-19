import { useEnv } from '@/context/EnvContext';
import { useGamepad } from '@/hooks/useGamepad';
import { useDeviceControlStore } from '@/store/deviceStore';
import { useSettingsStore } from '@/store/settingsStore';

/**
 * A controller's D-pad and sticks move between books, A opens the focused one,
 * and bound inputs page the shelf (#7201). Not on Android: its library gets the
 * controller as native keys, which reading the Web Gamepad API swallows. Only
 * "Set key" reads it there: those keys don't name the button (#9018).
 */
export const useLibraryGamepad = () => {
  const { appService } = useEnv();
  const gamepadEnabled = useSettingsStore((state) => state.settings.gamepadEnabled) !== false;
  const keyLearnMode = useDeviceControlStore((state) => state.keyLearnMode);

  useGamepad({
    enabled: !!appService && gamepadEnabled && (!appService.isAndroidApp || keyLearnMode),
  });
};
