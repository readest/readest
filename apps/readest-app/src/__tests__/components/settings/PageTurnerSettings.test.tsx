// @vitest-environment happy-dom
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { HardwarePageTurnerSettings } from '@/types/settings';

const h = vi.hoisted(() => ({
  appService: { isMobileApp: false, isAndroidApp: false },
  settings: {
    globalViewSettings: { volumeKeysToFlip: false },
    hardwarePageTurner: {
      enabled: true,
      bindings: {
        pagePrev: { source: 'dom', id: 'ArrowRight', label: 'Arrow Right' },
        pageNext: null,
        sectionPrev: null,
        sectionNext: null,
        refresh: null,
      },
    } satisfies HardwarePageTurnerSettings,
  },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: h.appService }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: h.settings }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => h.settings.globalViewSettings }),
}));

vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    setKeyLearnMode: vi.fn(),
    acquireVolumeKeyInterception: vi.fn(),
    releaseVolumeKeyInterception: vi.fn(),
  }),
}));

vi.mock('@/hooks/useResetSettings', () => ({
  useResetViewSettings: () => vi.fn(),
}));

vi.mock('@/helpers/settings', () => ({
  saveSysSettings: vi.fn(),
  saveViewSettings: vi.fn(),
}));

vi.mock('@/components/settings/primitives', () => ({
  BoxedList: ({ children }: PropsWithChildren) => <div>{children}</div>,
  SettingsRow: ({ children }: PropsWithChildren) => <div>{children}</div>,
  SettingsSwitchRow: () => null,
}));

import { saveSysSettings } from '@/helpers/settings';
import { eventDispatcher } from '@/utils/event';
import PageTurnerSettings from '@/components/settings/PageTurnerSettings';

beforeEach(() => {
  vi.clearAllMocks();
  h.appService = { isMobileApp: false, isAndroidApp: false };
});

afterEach(() => {
  cleanup();
});

describe('PageTurnerSettings key recorder', () => {
  test('waits through a modifier keydown and records the completed chord', () => {
    render(<PageTurnerSettings bookKey='book-1' />);
    fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));

    fireEvent.keyDown(window, { key: 'Control', code: 'ControlRight', ctrlKey: true });
    expect(saveSysSettings).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Next Page: Listening…' })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true });

    expect(saveSysSettings).toHaveBeenCalledWith(
      {},
      'hardwarePageTurner',
      expect.objectContaining({
        bindings: expect.objectContaining({
          pagePrev: { source: 'dom', id: 'ArrowRight', label: 'Arrow Right' },
          pageNext: {
            source: 'dom',
            id: 'ArrowRight',
            label: 'Arrow Right',
            ctrlKey: true,
          },
        }),
      }),
    );
    expect(screen.getByText('Ctrl + Arrow Right')).toBeTruthy();
  });

  test('records a released modifier when no chord key follows it', () => {
    render(<PageTurnerSettings bookKey='book-1' />);
    fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));

    fireEvent.keyDown(window, { key: 'Control', code: 'ControlRight', ctrlKey: true });
    expect(saveSysSettings).not.toHaveBeenCalled();

    fireEvent.keyUp(window, { key: 'Control', code: 'ControlRight' });

    expect(saveSysSettings).toHaveBeenCalledWith(
      {},
      'hardwarePageTurner',
      expect.objectContaining({
        bindings: expect.objectContaining({
          pageNext: { source: 'dom', id: 'ControlRight', label: 'ControlRight' },
        }),
      }),
    );
  });

  describe('controller input (#7201, #8599)', () => {
    const getGamepads = vi.fn<() => Gamepad[]>(() => []);

    beforeEach(() => {
      Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: getGamepads });
    });

    test('records a controller press under its own name', () => {
      render(<PageTurnerSettings bookKey='book-1' />);
      fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));

      let claimed = false;
      act(() => {
        claimed = eventDispatcher.dispatchSync('gamepad-input', {
          id: 'Button12',
          standard: true,
        });
      });

      expect(claimed).toBe(true);
      expect(saveSysSettings).toHaveBeenCalledWith(
        {},
        'hardwarePageTurner',
        expect.objectContaining({
          bindings: expect.objectContaining({
            pageNext: { source: 'gamepad', id: 'Button12', label: 'D-pad Up' },
          }),
        }),
      );
      expect(screen.getByText('D-pad Up')).toBeTruthy();
    });

    test('leaves controller presses alone when not listening', () => {
      render(<PageTurnerSettings bookKey='book-1' />);

      expect(
        eventDispatcher.dispatchSync('gamepad-input', { id: 'Button12', standard: true }),
      ).toBe(false);
    });

    test('reads the controller itself while listening outside a book', () => {
      render(<PageTurnerSettings bookKey='' />);
      expect(getGamepads).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));

      expect(getGamepads).toHaveBeenCalled();
    });

    test('leaves the library to native controller keys on Android', () => {
      h.appService = { isMobileApp: true, isAndroidApp: true };
      render(<PageTurnerSettings bookKey='' />);

      fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));

      expect(getGamepads).not.toHaveBeenCalled();
    });

    test("leaves the controller to the reader's own hook inside a book", () => {
      render(<PageTurnerSettings bookKey='book-1' />);

      fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));

      expect(getGamepads).not.toHaveBeenCalled();
    });
  });
});
