// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SystemSettings } from '@/types/settings';
import type { FileSystem } from '@/types/system';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import { getDefaultViewSettings } from '@/services/settingsService';
import { DEFAULT_ANNOTATION_TOOLBAR_ITEMS } from '@/utils/annotationToolbar';
import { useSettingsStore } from '@/store/settingsStore';
import ControlPanel from '@/components/settings/ControlPanel';

const storageKey = 'control-panel-update-reset';
const defaultViewSettings = getDefaultViewSettings({
  fs: {} as FileSystem,
  isMobile: false,
  isEink: false,
  isAppDataSandbox: false,
});
const appService = {
  isMobileApp: false,
  hasUpdater: true,
  supportsViewTransitionGroup: true,
  getDefaultViewSettings: () => defaultViewSettings,
  saveSettings: async (settings: SystemSettings) => {
    localStorage.setItem(storageKey, JSON.stringify(settings));
  },
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => appService }, appService }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

const readerState = {
  bookKeys: [],
  getView: () => null,
  getViews: () => [],
  getViewSettings: () => undefined,
  getViewState: () => undefined,
  setViewSettings: vi.fn(),
  recreateViewer: vi.fn(),
};
vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(() => readerState, { getState: () => readerState }),
}));
const bookState = {
  getBookData: () => undefined,
  getConfig: () => undefined,
  saveConfig: vi.fn(),
};
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: Object.assign(() => bookState, { getState: () => bookState }),
}));
vi.mock('@/hooks/useEinkMode', () => ({
  useEinkMode: () => ({ applyEinkMode: vi.fn() }),
}));
const platform = vi.hoisted(() => ({ tauri: false }));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => platform.tauri,
  getInitializedAppService: () => null,
}));
vi.mock('@/utils/share', () => ({ canShareText: () => true }));
vi.mock('@/utils/telemetry', () => ({ optInTelemetry: vi.fn(), optOutTelemetry: vi.fn() }));
vi.mock('@/components/settings/PageTurnerSettings', () => ({ default: () => null }));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/style')>()),
  getStyles: () => '',
}));
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({ applyPageTurnAttributes: vi.fn() }));

const autoCheckSwitch = () =>
  screen.getByLabelText<HTMLInputElement>(/^Check Updates on Start/, { selector: 'input' });
const nightlySwitch = () =>
  screen.getByLabelText<HTMLInputElement>(/^Nightly Builds/, { selector: 'input' });
const savedSettings = (): SystemSettings => JSON.parse(localStorage.getItem(storageKey)!);

beforeEach(() => {
  appService.hasUpdater = true;
  platform.tauri = false;
  useSettingsStore.setState({
    settings: {
      ...DEFAULT_SYSTEM_SETTINGS,
      globalViewSettings: { ...defaultViewSettings },
      autoCheckUpdates: false,
      updateChannel: 'nightly',
      telemetryEnabled: false,
      gamepadEnabled: false,
    } as SystemSettings,
  });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(storageKey);
});

describe('Behavior update settings reset', () => {
  it('restores the update defaults in the controls and persisted settings', async () => {
    const registerReset = vi.fn<(reset: () => void) => void>();
    const panel = render(<ControlPanel bookKey='' onRegisterReset={registerReset} />);
    expect(autoCheckSwitch().checked).toBe(false);
    expect(nightlySwitch().checked).toBe(true);

    await act(async () => registerReset.mock.calls[0]![0]());

    expect.soft(autoCheckSwitch().checked).toBe(true);
    expect.soft(nightlySwitch().checked).toBe(false);
    expect.soft(savedSettings()).toMatchObject({
      autoCheckUpdates: true,
      updateChannel: 'stable',
      telemetryEnabled: false,
      gamepadEnabled: false,
    });

    panel.unmount();
    useSettingsStore.setState({ settings: savedSettings() });
    render(<ControlPanel bookKey='' onRegisterReset={() => {}} />);
    expect(autoCheckSwitch().checked).toBe(true);
    expect(nightlySwitch().checked).toBe(false);
  });

  it('resets preferences changed after the reset callback was registered', async () => {
    useSettingsStore.getState().setSettings({
      ...useSettingsStore.getState().settings,
      autoCheckUpdates: true,
      updateChannel: 'stable',
    });
    const registerReset = vi.fn<(reset: () => void) => void>();
    render(<ControlPanel bookKey='' onRegisterReset={registerReset} />);

    await act(async () => {
      fireEvent.click(autoCheckSwitch());
      fireEvent.click(nightlySwitch());
    });
    expect(autoCheckSwitch().checked).toBe(false);
    expect(nightlySwitch().checked).toBe(true);

    await act(async () => registerReset.mock.calls[0]![0]());
    await act(async () => registerReset.mock.calls[0]![0]());

    expect(autoCheckSwitch().checked).toBe(true);
    expect(nightlySwitch().checked).toBe(false);
    expect(savedSettings()).toMatchObject({ autoCheckUpdates: true, updateChannel: 'stable' });
  });

  it('leaves update preferences alone when the app has no updater', async () => {
    appService.hasUpdater = false;
    const registerReset = vi.fn<(reset: () => void) => void>();
    render(<ControlPanel bookKey='' onRegisterReset={registerReset} />);
    expect(screen.queryByLabelText(/^Nightly Builds/, { selector: 'input' })).toBeNull();

    await act(async () => registerReset.mock.calls[0]![0]());

    expect(savedSettings()).toMatchObject({ autoCheckUpdates: false, updateChannel: 'nightly' });
  });
});

describe('Behavior selection toolbar reset', () => {
  it('restores the default toolbar and empties its More drawer', async () => {
    useSettingsStore.setState({
      settings: {
        ...useSettingsStore.getState().settings,
        globalViewSettings: {
          ...defaultViewSettings,
          annotationToolbarItems: ['copy'],
          annotationToolbarMoreItems: ['highlight', 'xray'],
        },
      },
    });
    const registerReset = vi.fn<(reset: () => void) => void>();
    render(<ControlPanel bookKey='' onRegisterReset={registerReset} />);

    await act(async () => registerReset.mock.calls[0]![0]());

    expect(savedSettings().globalViewSettings).toMatchObject({
      annotationToolbarItems: DEFAULT_ANNOTATION_TOOLBAR_ITEMS,
      annotationToolbarMoreItems: [],
    });
  });
});

describe('Behavior animation reset', () => {
  it.each([
    'slide',
    'curl',
  ] as const)('restores the push animation style from %s', async (style) => {
    useSettingsStore.setState({
      settings: {
        ...useSettingsStore.getState().settings,
        globalViewSettings: { ...defaultViewSettings, animated: true, pageTurnStyle: style },
      },
    });
    const registerReset = vi.fn<(reset: () => void) => void>();
    render(<ControlPanel bookKey='' onRegisterReset={registerReset} />);
    const styleSelect = () =>
      screen.getByLabelText<HTMLSelectElement>('Animation Style', { selector: 'select' });
    expect(styleSelect().value).toBe(style);

    await act(async () => registerReset.mock.calls[0]![0]());

    expect(styleSelect().value).toBe('push');
    expect(savedSettings().globalViewSettings).toMatchObject({
      animated: false,
      pageTurnStyle: 'push',
    });
  });
});

describe('Animation style options', () => {
  const useStyle = (style: 'curl' | 'flip') =>
    useSettingsStore.setState({
      settings: {
        ...useSettingsStore.getState().settings,
        globalViewSettings: { ...defaultViewSettings, animated: true, pageTurnStyle: style },
      },
    });
  const styleSelect = () =>
    screen.getByLabelText<HTMLSelectElement>('Animation Style', { selector: 'select' });
  const styleValues = () => Array.from(styleSelect().options, (option) => option.value);

  it('offers Page Flip in the apps', () => {
    platform.tauri = true;
    useStyle('flip');
    render(<ControlPanel bookKey='' onRegisterReset={() => {}} />);
    expect(styleValues()).toEqual(['push', 'slide', 'curl', 'flip']);
    expect(styleSelect().value).toBe('flip');
  });

  // Another device can sync Page Flip here; it turns as Page Curl, so the
  // select shows that rather than Push.
  it('shows a synced Page Flip as Page Curl on the web', () => {
    useStyle('flip');
    render(<ControlPanel bookKey='' onRegisterReset={() => {}} />);
    expect(styleValues()).toEqual(['push', 'slide', 'curl']);
    expect(styleSelect().value).toBe('curl');
  });
});
