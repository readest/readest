// @vitest-environment happy-dom
import type { PropsWithChildren } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLibraryGamepad } from '@/app/library/hooks/useLibraryGamepad';
import PageTurnerSettings from '@/components/settings/PageTurnerSettings';
import { saveSysSettings } from '@/helpers/settings';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

// "Set key" in the Android library's Settings (#9018).

const h = vi.hoisted(() => ({
  env: { envConfig: {}, appService: { isMobileApp: true, isAndroidApp: true } },
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => h.env }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/hooks/useResetSettings', () => ({ useResetViewSettings: () => vi.fn() }));
vi.mock('@/hooks/useEinkRefreshSupported', () => ({ useEinkRefreshSupported: () => false }));
vi.mock('@/helpers/settings', () => ({ saveSysSettings: vi.fn(), saveViewSettings: vi.fn() }));
vi.mock('@/utils/bridge', () => ({ interceptKeys: vi.fn() }));
vi.mock('@/components/settings/primitives', () => ({
  BoxedList: ({ children }: PropsWithChildren) => <div>{children}</div>,
  SettingsRow: ({ children }: PropsWithChildren) => <div>{children}</div>,
  SettingsSwitchRow: () => null,
}));

const pad = (pressed: number[]) =>
  ({
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, (_, index) => ({ pressed: pressed.includes(index) })),
    connected: true,
    mapping: 'standard',
  }) as unknown as Gamepad;

const getGamepads = vi.fn<() => Gamepad[]>();
const frames = new Map<number, FrameRequestCallback>();
let lastFrame = 0;
const nextFrame = () =>
  act(() => {
    const due = [...frames.values()];
    frames.clear();
    due.forEach((frame) => frame(0));
  });

const Library = () => {
  useLibraryGamepad();
  return <PageTurnerSettings bookKey='' />;
};

beforeEach(() => {
  vi.clearAllMocks();
  frames.clear();
  getGamepads.mockReturnValue([pad([])]);
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: getGamepads });
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
    frames.set(++lastFrame, frame);
    return lastFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  useSettingsStore.setState({
    settings: {
      globalViewSettings: { volumeKeysToFlip: false },
      hardwarePageTurner: {
        enabled: true,
        bindings: {
          pagePrev: null,
          pageNext: null,
          sectionPrev: null,
          sectionNext: null,
          refresh: null,
        },
      },
    } as unknown as SystemSettings,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Set key in the Android library's Settings", () => {
  it.each([
    ['Button X', 2],
    ['Right Trigger', 7],
  ])('records %s by name', (label, button) => {
    render(<Library />);
    fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));
    getGamepads.mockReturnValue([pad([button])]);
    nextFrame();

    expect(saveSysSettings).toHaveBeenCalledWith(
      {},
      'hardwarePageTurner',
      expect.objectContaining({
        bindings: expect.objectContaining({
          pageNext: { source: 'gamepad', id: `Button${button}`, label },
        }),
      }),
    );
    expect(screen.getByText(label)).toBeTruthy();
  });

  it('reads the controller only while it listens, so native keys still move focus', () => {
    render(<Library />);
    expect(getGamepads).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));
    expect(getGamepads).toHaveBeenCalled();
    getGamepads.mockReturnValue([pad([2])]);
    nextFrame();
    getGamepads.mockReturnValue([pad([])]);
    nextFrame();

    getGamepads.mockClear();
    nextFrame();
    expect(getGamepads).not.toHaveBeenCalled();
  });

  it('reads on while the recorded button is held, so a held B is not Back', () => {
    render(<Library />);
    fireEvent.click(screen.getByRole('button', { name: 'Next Page: Set key' }));
    getGamepads.mockReturnValue([pad([1])]);
    nextFrame();
    expect(screen.getByText('Button B')).toBeTruthy();

    nextFrame();
    getGamepads.mockClear();
    nextFrame();
    expect(getGamepads).toHaveBeenCalled();
  });
});
