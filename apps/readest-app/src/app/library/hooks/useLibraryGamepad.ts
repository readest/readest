import { useEffect, useState } from 'react';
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
  const learning = gamepadEnabled && !!appService?.isAndroidApp && keyLearnMode;
  const [reading, setReading] = useState(false);

  // Read on until the recorded button is let go: its repeats would arrive as
  // native keys, and a held B would go Back.
  useEffect(() => {
    if (learning) setReading(true);
    if (learning || !reading) return;
    let frame = 0;
    const check = () => {
      const held = navigator.getGamepads().some((pad) => pad?.buttons.some((b) => b.pressed));
      if (held) frame = requestAnimationFrame(check);
      else setReading(false);
    };
    check();
    return () => cancelAnimationFrame(frame);
  }, [learning, reading]);

  useGamepad({
    enabled:
      !!appService && gamepadEnabled && (!appService.isAndroidApp || keyLearnMode || reading),
  });
};
