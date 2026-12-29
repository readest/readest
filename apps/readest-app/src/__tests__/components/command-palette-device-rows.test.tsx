// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const device = vi.hoisted(() => ({
  appService: {} as { isMobile: boolean; isMobileApp: boolean; isAndroidApp: boolean },
  einkRefresh: false,
  asked: [] as boolean[],
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: device.appService }),
}));
vi.mock('@/hooks/useEinkRefreshSupported', () => ({
  useEinkRefreshSupported: (enabled = true) => {
    device.asked.push(enabled);
    return enabled && device.einkRefresh;
  },
}));
vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));

import {
  CommandPaletteProvider,
  useCommandPalette,
} from '@/components/command-palette/CommandPaletteProvider';

let palette: ReturnType<typeof useCommandPalette>;
const Probe = () => {
  palette = useCommandPalette();
  return null;
};

// Rows that ControlPanel shows on some devices only.
const DEVICE_ROWS = {
  'Auto Full Refresh': 'settings.control.autoFullRefresh',
  'Always Show Status Bar': 'settings.control.alwaysShowStatusBar',
  'Cover Screen': 'settings.control.coverScreen',
  'Open Links in App': 'settings.control.openLinksInApp',
  'Auto-hide Cursor': 'settings.control.autohideCursor',
};

afterEach(cleanup);

describe('settings search', () => {
  test.each([
    ['a desktop app or browser', {}, ['Auto-hide Cursor']],
    ['a phone browser', { isMobile: true }, []],
    [
      'the iPhone app',
      { isMobile: true, isMobileApp: true },
      ['Always Show Status Bar', 'Open Links in App'],
    ],
    [
      'the Android app',
      { isMobile: true, isMobileApp: true, isAndroidApp: true },
      ['Always Show Status Bar', 'Cover Screen', 'Open Links in App'],
    ],
    [
      'an e-ink reader with a full refresh',
      { isMobile: true, isMobileApp: true, isAndroidApp: true, einkRefresh: true },
      ['Auto Full Refresh', 'Always Show Status Bar', 'Cover Screen', 'Open Links in App'],
    ],
  ])('finds only the rows that %s has', (_name, has, shown) => {
    const { einkRefresh, ...platform } = {
      isMobile: false,
      isMobileApp: false,
      isAndroidApp: false,
      einkRefresh: false,
      ...has,
    };
    device.appService = platform;
    device.einkRefresh = einkRefresh;
    device.asked = [];
    render(
      <CommandPaletteProvider>
        <Probe />
      </CommandPaletteProvider>,
    );
    expect(device.asked).not.toContain(true);
    act(() => palette.open());
    const found = Object.entries(DEVICE_ROWS).filter(([label, id]) => {
      act(() => palette.setQuery(label));
      return palette.results.some(({ item }) => item.id === id);
    });
    expect(found.map(([label]) => label)).toEqual(shown);
  });
});
