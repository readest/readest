import { useCallback, useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useDeviceControlStore } from '@/store/deviceStore';
import { GAMEPAD_INPUT_EVENT } from '@/hooks/useGamepad';
import { eventDispatcher } from '@/utils/event';
import { isPencilNativeKey, normalizeDomKeyEvent, resolvePageTurn } from '@/utils/keybinding';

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
      if (!scroller) return;
      const viewport = scroller.getBoundingClientRect();
      const top = scroller.scrollTop;
      const height = scroller.clientHeight;
      const anchors: { top: number; bottom: number }[] = [];
      let headingTop: number | undefined;
      for (const row of scroller.querySelectorAll<HTMLElement>('[data-page-row]')) {
        const bounds = row.getBoundingClientRect();
        const rowTop = bounds.top - viewport.top + top;
        if (row.dataset['pageRow'] === 'heading' || row.dataset['pageRow'] === 'divider') {
          headingTop ??= rowTop;
        } else {
          anchors.push({ top: headingTop ?? rowTop, bottom: bounds.bottom - viewport.top + top });
          headingTop = undefined;
        }
      }
      // Repeat a partly visible row on the next page. Group headings/dividers
      // with their first row rather than leaving a heading alone at the bottom.
      // A single oversized row (for example a large-cover carousel) still needs
      // to be traversable. Never skip its middle or get stuck on its heading.
      let next: number;
      if (direction > 0) {
        const cut = anchors.filter((row) => row.bottom > top + height + 1);
        // Beside a masonry tile taller than the page, start at the next tile it
        // cut off, so that one shows in full.
        next =
          cut[0] && cut[0].top > top + 1
            ? cut[0].top
            : Math.min(cut.find((row) => row.top > top + 1)?.top ?? Infinity, top + height);
      } else {
        const target = anchors.find((row) => row.top >= top - height - 1 && row.top < top - 1);
        // Masonry tiles sit beside each other, so starting at the first one can
        // cut off another at the bottom that the top of this page cut off too.
        // End the page low enough to show that one in full. Grid rows never
        // sit side by side, so grids page as before.
        const beside = (row: (typeof anchors)[number]) =>
          anchors.some(
            (other) => other !== row && other.top < row.bottom - 1 && other.bottom > row.top + 1,
          );
        const cutAbove = anchors.filter(
          (row) =>
            row.top < top - 1 &&
            row.bottom > top + 1 &&
            row.bottom - row.top <= height &&
            beside(row),
        );
        next = target
          ? Math.max(target.top, ...cutAbove.map((row) => row.bottom - height))
          : top - height;
      }
      scroller.scrollTo({ top: Math.max(0, next), behavior: 'instant' });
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
