import { useCallback, useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useDeviceControlStore } from '@/store/deviceStore';
import { GAMEPAD_INPUT_EVENT } from '@/hooks/useGamepad';
import { eventDispatcher } from '@/utils/event';
import { isPencilNativeKey, normalizeDomKeyEvent, resolvePageTurn } from '@/utils/keybinding';
import { turnRowPage } from '@/utils/rowPaging';

// Android's library gets the D-pad as arrow keys, while the reader reads it
// through the Gamepad API: a binding recorded there names the D-pad button.
const ANDROID_DPAD: Record<string, string> = {
  ArrowUp: 'Button12',
  ArrowDown: 'Button13',
  ArrowLeft: 'Button14',
  ArrowRight: 'Button15',
};

export function useLibraryPagination(scroller: HTMLElement | null, enabled: boolean) {
  const { appService } = useEnv();
  const hardware = useSettingsStore((s) => s.settings.hardwarePageTurner);
  const volumeKeys = useSettingsStore((s) => !!s.settings.globalViewSettings?.volumeKeysToFlip);

  const turnPage = useCallback(
    (direction: number) => {
      if (scroller) turnRowPage(scroller, direction);
    },
    [scroller],
  );

  useEffect(() => {
    if (!enabled || !scroller) return;
    const blocked = (target: EventTarget | null) => {
      const element = target instanceof HTMLElement ? target : document.activeElement;
      return (
        (element instanceof HTMLElement &&
          !!element.closest(
            'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
          )) ||
        Array.from(
          document.querySelectorAll<HTMLElement>(
            'dialog[open], [role="dialog"], [role="menu"], [data-capture-blocking-overlay="true"], [data-shortcut-recording="true"]',
          ),
        ).some((el) => el.getClientRects().length > 0)
      );
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || blocked(event.target)) return;
      const dpad = appService?.isAndroidApp && ANDROID_DPAD[event.key];
      const action =
        hardware &&
        (resolvePageTurn(hardware, normalizeDomKeyEvent(event)) ||
          (dpad ? resolvePageTurn(hardware, { source: 'gamepad', id: dpad }) : null));
      let direction = action === 'pagePrev' ? -1 : action === 'pageNext' ? 1 : 0;
      if (!action && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey)
        direction = event.key === 'PageUp' ? -1 : event.key === 'PageDown' ? 1 : 0;
      if (!direction) return;
      // Preserve native activation of focused controls even if Enter/Space is bound.
      if (
        (event.key === 'Enter' || event.key === ' ') &&
        event.target instanceof HTMLElement &&
        event.target.closest('button, a, [role="button"]')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) turnPage(direction);
    };
    const onNativeKey = (event: CustomEvent) => {
      if (blocked(document.activeElement)) return;
      const keyName = event.detail?.keyName;
      if (volumeKeys && (keyName === 'VolumeUp' || keyName === 'VolumeDown')) {
        turnPage(keyName === 'VolumeUp' ? -1 : 1);
        return;
      }
      if (!hardware) return;
      const action = resolvePageTurn(hardware, { source: 'native', id: keyName });
      if (action === 'pagePrev' || action === 'pageNext') turnPage(action === 'pagePrev' ? -1 : 1);
    };
    const onGamepadInput = (event: CustomEvent): boolean => {
      const id = event.detail?.id;
      if (!hardware || typeof id !== 'string' || blocked(document.activeElement)) return false;
      const action = resolvePageTurn(hardware, { source: 'gamepad', id });
      if (action !== 'pagePrev' && action !== 'pageNext') return false;
      turnPage(action === 'pagePrev' ? -1 : 1);
      return true;
    };
    const nativeBindings = hardware?.enabled
      ? [hardware.bindings.pagePrev, hardware.bindings.pageNext].filter(
          (b) => b?.source === 'native',
        )
      : [];
    const device = useDeviceControlStore.getState();
    const intercept =
      appService?.isMobileApp && nativeBindings.some((b) => b && !isPencilNativeKey(b.id));
    if (intercept) device.acquirePageTurnerKeyInterception();
    if (appService?.isMobileApp && nativeBindings.length) device.ensureKeyForwarding();
    const interceptVolume = appService?.isMobileApp && volumeKeys;
    if (interceptVolume) device.acquireVolumeKeyInterception();
    window.addEventListener('keydown', onKey, true);
    eventDispatcher.on('native-key-down', onNativeKey);
    eventDispatcher.onSync(GAMEPAD_INPUT_EVENT, onGamepadInput);
    return () => {
      eventDispatcher.offSync(GAMEPAD_INPUT_EVENT, onGamepadInput);
      window.removeEventListener('keydown', onKey, true);
      eventDispatcher.off('native-key-down', onNativeKey);
      if (intercept) device.releasePageTurnerKeyInterception();
      if (interceptVolume) device.releaseVolumeKeyInterception();
    };
  }, [enabled, scroller, hardware, volumeKeys, appService, turnPage]);

  return turnPage;
}
