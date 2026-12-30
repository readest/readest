// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const platform = vi.hoisted(() => ({
  isWindowsApp: false,
  isMobileApp: false,
  hasOrientationLock: false,
  systemDictionary: false,
}));

/**
 * Settings > Behavior > Device: Gamepad Support (issue #5979), Hide Bookshelf
 * Buttons and Orientation.
 *
 * Gamepad Support (issue #5979).
 *
 * The reader polls the Web Gamepad API and replays every button as a
 * synthetic key event. On a Steam Deck that fights Steam Input, which is
 * already mapping the same physical buttons to keys, so every press lands
 * twice. There was no way to turn the built-in support off.
 */

const sysSettings: Record<string, unknown> = { gamepadEnabled: true };
const view = { bookEink: false, globalEink: false };

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { ...platform } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => null,
    getViews: () => [],
    getViewSettings: () => ({
      scrolled: false,
      noContinuousScroll: false,
      isEink: view.bookEink,
      screenOrientation: 'auto',
      showInstantDrawButton: true,
    }),
    recreateViewer: vi.fn(),
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: () => ({ isFixedLayout: false, book: { format: 'EPUB' } }),
  }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalViewSettings: { isEink: view.globalEink }, ...sysSettings },
  }),
}));

vi.mock('@/hooks/useResetSettings', () => ({
  useResetViewSettings: () => vi.fn(),
}));

vi.mock('@/hooks/useEinkMode', () => ({
  useEinkMode: () => ({ applyEinkMode: vi.fn() }),
}));

const saveSysSettings = vi.fn();
const saveViewSettings = vi.fn();
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (...args: unknown[]) => saveViewSettings(...args),
  saveSysSettings: (...args: unknown[]) => saveSysSettings(...args),
}));

const lockScreenOrientation = vi.fn();
vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/bridge')>()),
  lockScreenOrientation: (...args: unknown[]) => lockScreenOrientation(...args),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@/utils/share', () => ({
  canShareText: () => true,
}));

vi.mock('@/services/dictionaries/systemDictionary', () => ({
  isSystemDictionarySupported: () => platform.systemDictionary,
}));

vi.mock('@/utils/telemetry', () => ({
  optInTelemetry: vi.fn(),
  optOutTelemetry: vi.fn(),
}));

// Unrelated to the Device section and pulls in the device-control store.
vi.mock('@/components/settings/PageTurnerSettings', () => ({
  default: () => null,
}));

vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/style')>()),
  getStyles: () => '',
}));
vi.mock('@/utils/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/config')>()),
  getMaxInlineSize: () => 720,
}));
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({
  applyPageTurnAttributes: vi.fn(),
}));

import ControlPanel from '@/components/settings/ControlPanel';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';

const gamepadSwitch = () =>
  screen
    .getByText('Gamepad Support')
    .closest('[data-setting-id="settings.control.gamepadEnabled"]')
    ?.querySelector('input') as HTMLInputElement | null;

afterEach(() => {
  cleanup();
  saveSysSettings.mockClear();
  saveViewSettings.mockClear();
  lockScreenOrientation.mockClear();
  sysSettings['gamepadEnabled'] = true;
  view.bookEink = false;
  view.globalEink = false;
  platform.isWindowsApp = false;
  platform.isMobileApp = false;
  platform.hasOrientationLock = false;
  platform.systemDictionary = false;
  vi.mocked(invoke).mockReset();
});

const thumbnailSwitch = () =>
  document.querySelector<HTMLInputElement>(
    '[data-setting-id="settings.control.explorerThumbnails"] input',
  )!;

describe('Windows Explorer thumbnail preference (#7206)', () => {
  it('is hidden outside the Windows app and does not query the registry', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(screen.queryByText('Use Readest for File Explorer thumbnails')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('starts off, persists an explicit opt-in, and reloads the device preference', async () => {
    platform.isWindowsApp = true;
    let enabled = false;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'get_explorer_thumbnails_enabled') return enabled;
      if (command === 'set_explorer_thumbnails_enabled') {
        enabled = (args as { enabled: boolean }).enabled;
        return;
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const panel = render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    await waitFor(() => expect(thumbnailSwitch().disabled).toBe(false));
    expect(thumbnailSwitch().checked).toBe(false);
    fireEvent.click(thumbnailSwitch());
    await waitFor(() => expect(thumbnailSwitch().checked).toBe(true));
    expect(invoke).toHaveBeenCalledWith('set_explorer_thumbnails_enabled', { enabled: true });
    expect(saveSysSettings).not.toHaveBeenCalled();
    panel.unmount();
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    await waitFor(() => expect(thumbnailSwitch().checked).toBe(true));
    fireEvent.click(thumbnailSwitch());
    await waitFor(() => expect(thumbnailSwitch().checked).toBe(false));
    expect(invoke).toHaveBeenCalledWith('set_explorer_thumbnails_enabled', { enabled: false });
  });

  it('allows an explicit opt-in after the initial preference read fails', async () => {
    platform.isWindowsApp = true;
    let readFailed = false;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'get_explorer_thumbnails_enabled' && !readFailed) {
        readFailed = true;
        throw new Error('Invalid registry value');
      }
      if (command === 'get_tray_settings') {
        return { trayIcon: false, closeToTray: false, launchAtSignIn: false, startInTray: false };
      }
      return undefined;
    });
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(thumbnailSwitch().disabled).toBe(false);
    fireEvent.click(thumbnailSwitch());
    await waitFor(() => expect(thumbnailSwitch().checked).toBe(true));
    expect(invoke).toHaveBeenCalledWith('set_explorer_thumbnails_enabled', { enabled: true });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the saved value while a write is pending and after a failed write', async () => {
    platform.isWindowsApp = true;
    let rejectWrite: (error: Error) => void = () => {};
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'get_explorer_thumbnails_enabled') return Promise.resolve(true);
      return new Promise((_resolve, reject) => {
        rejectWrite = reject;
      });
    });
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    await waitFor(() => expect(thumbnailSwitch().checked).toBe(true));
    fireEvent.click(thumbnailSwitch());
    expect(thumbnailSwitch().disabled).toBe(true);
    expect(thumbnailSwitch().checked).toBe(true);
    await act(async () => rejectWrite(new Error('Access denied')));
    expect(thumbnailSwitch().checked).toBe(true);
    expect(thumbnailSwitch().disabled).toBe(false);
    expect(screen.getByRole('alert').textContent).toContain(
      'Could not update File Explorer thumbnails',
    );
  });
});

describe('Windows system tray and startup (#8727)', () => {
  type TraySettings = {
    trayIcon: boolean;
    closeToTray: boolean;
    launchAtSignIn: boolean;
    startInTray: boolean;
  };
  const traySwitch = (id: string) =>
    document.querySelector<HTMLInputElement>(`[data-setting-id="settings.control.${id}"] input`)!;
  const mockRegistry = (saved: TraySettings) =>
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'get_tray_settings') return { ...saved };
      if (command === 'set_tray_settings') {
        Object.assign(saved, (args as { settings: TraySettings }).settings);
        return;
      }
      if (command === 'get_explorer_thumbnails_enabled') return false;
      throw new Error(`Unexpected command: ${command}`);
    });

  it('is hidden outside the Windows app and does not query the registry', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(screen.queryByText('Show Tray Icon')).toBeNull();
    expect(screen.queryByText('Launch at Sign-In')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('starts off and saves each switch with the others unchanged', async () => {
    platform.isWindowsApp = true;
    const saved = {
      trayIcon: false,
      closeToTray: false,
      launchAtSignIn: false,
      startInTray: false,
    };
    mockRegistry(saved);
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(await screen.findByText('Show Tray Icon')).toBeTruthy();
    await waitFor(() => expect(traySwitch('trayIcon').disabled).toBe(false));
    expect(traySwitch('trayIcon').checked).toBe(false);
    // Both need the icon: without it a hidden window has no way back.
    expect(traySwitch('closeToTray').disabled).toBe(true);
    expect(traySwitch('startInTray').disabled).toBe(true);
    expect(traySwitch('launchAtSignIn').disabled).toBe(false);

    fireEvent.click(traySwitch('trayIcon'));
    await waitFor(() => expect(traySwitch('closeToTray').disabled).toBe(false));
    expect(invoke).toHaveBeenCalledWith('set_tray_settings', {
      settings: { trayIcon: true, closeToTray: false, launchAtSignIn: false, startInTray: false },
    });
    // Starting in the tray also needs a launch at sign-in.
    expect(traySwitch('startInTray').disabled).toBe(true);

    fireEvent.click(traySwitch('closeToTray'));
    await waitFor(() => expect(traySwitch('closeToTray').checked).toBe(true));
    fireEvent.click(traySwitch('launchAtSignIn'));
    await waitFor(() => expect(traySwitch('startInTray').disabled).toBe(false));
    fireEvent.click(traySwitch('startInTray'));
    await waitFor(() => expect(traySwitch('startInTray').checked).toBe(true));
    expect(saved).toEqual({
      trayIcon: true,
      closeToTray: true,
      launchAtSignIn: true,
      startInTray: true,
    });
    expect(saveSysSettings).not.toHaveBeenCalled();
  });

  it('shows the saved registry values', async () => {
    platform.isWindowsApp = true;
    mockRegistry({ trayIcon: true, closeToTray: true, launchAtSignIn: true, startInTray: false });
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(await screen.findByText('Show Tray Icon')).toBeTruthy();
    await waitFor(() => expect(traySwitch('trayIcon').checked).toBe(true));
    expect(traySwitch('closeToTray').checked).toBe(true);
    expect(traySwitch('launchAtSignIn').checked).toBe(true);
    expect(traySwitch('startInTray').checked).toBe(false);
    expect(traySwitch('startInTray').disabled).toBe(false);
  });

  it('keeps the saved values and says so when a write fails', async () => {
    platform.isWindowsApp = true;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'get_tray_settings') {
        return { trayIcon: false, closeToTray: false, launchAtSignIn: false, startInTray: false };
      }
      if (command === 'set_tray_settings') throw new Error('Could not create the tray icon');
      if (command === 'get_explorer_thumbnails_enabled') return false;
      throw new Error(`Unexpected command: ${command}`);
    });
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(await screen.findByText('Show Tray Icon')).toBeTruthy();
    await waitFor(() => expect(traySwitch('trayIcon').disabled).toBe(false));
    fireEvent.click(traySwitch('trayIcon'));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'Could not update the system tray settings',
      ),
    );
    expect(traySwitch('trayIcon').checked).toBe(false);
    expect(traySwitch('trayIcon').disabled).toBe(false);
    expect(traySwitch('closeToTray').disabled).toBe(true);
  });

  it('writes nothing and says so when the saved values cannot be read', async () => {
    platform.isWindowsApp = true;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'get_tray_settings') throw new Error('Invalid registry value type');
      if (command === 'get_explorer_thumbnails_enabled') return false;
      throw new Error(`Unexpected command: ${command}`);
    });
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'Could not load the system tray settings',
      ),
    );
    // A write sends all four values, so it would replace the unread ones.
    for (const id of ['trayIcon', 'closeToTray', 'launchAtSignIn', 'startInTray']) {
      expect(traySwitch(id).disabled).toBe(true);
    }
    fireEvent.click(traySwitch('launchAtSignIn'));
    expect(invoke).not.toHaveBeenCalledWith('set_tray_settings', expect.anything());
  });
});

describe('Settings > Behavior > Device > Gamepad Support', () => {
  it('reflects the saved gamepad preference', () => {
    sysSettings['gamepadEnabled'] = false;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(gamepadSwitch()?.checked).toBe(false);
  });

  it('persists the gamepad preference when toggled off', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(gamepadSwitch()?.checked).toBe(true);

    fireEvent.click(gamepadSwitch()!);

    expect(saveSysSettings).toHaveBeenCalledWith({}, 'gamepadEnabled', false);
  });
});

// #8663
describe('Settings > Behavior > Device > Keep Screen Awake During Read Aloud', () => {
  const settingSwitch = (id: string) =>
    document.querySelector<HTMLInputElement>(`[data-setting-id="settings.control.${id}"] input`)!;

  beforeEach(() => {
    sysSettings['screenWakeLock'] = false;
    sysSettings['ttsScreenWakeLock'] = false;
  });

  afterEach(() => {
    delete sysSettings['screenWakeLock'];
    delete sysSettings['ttsScreenWakeLock'];
  });

  it('is off by default', () => {
    expect(DEFAULT_SYSTEM_SETTINGS.ttsScreenWakeLock).toBe(false);
  });

  it('saves the choice and leaves Keep Screen Awake as it is', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(settingSwitch('ttsScreenWakeLock').checked).toBe(false);

    fireEvent.click(settingSwitch('ttsScreenWakeLock'));

    expect(saveSysSettings).toHaveBeenCalledWith({}, 'ttsScreenWakeLock', true);
    expect(saveSysSettings).not.toHaveBeenCalledWith({}, 'screenWakeLock', expect.anything());
  });

  it('shows on and locked while Keep Screen Awake covers it, then its own value', () => {
    sysSettings['screenWakeLock'] = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(settingSwitch('ttsScreenWakeLock').checked).toBe(true);
    expect(settingSwitch('ttsScreenWakeLock').disabled).toBe(true);

    fireEvent.click(settingSwitch('screenWakeLock'));

    expect(settingSwitch('ttsScreenWakeLock').checked).toBe(false);
    expect(settingSwitch('ttsScreenWakeLock').disabled).toBe(false);
    expect(saveSysSettings).not.toHaveBeenCalledWith({}, 'ttsScreenWakeLock', expect.anything());
  });
});

// #9518
describe('Settings > Behavior > Device > Open Links in App', () => {
  const linksSwitch = () =>
    document.querySelector<HTMLInputElement>(
      '[data-setting-id="settings.control.openLinksInApp"] input',
    );

  beforeEach(() => {
    sysSettings['openLinksInApp'] = false;
  });

  afterEach(() => {
    delete sysSettings['openLinksInApp'];
  });

  it('is off by default', () => {
    expect(DEFAULT_SYSTEM_SETTINGS.openLinksInApp).toBe(false);
  });

  it('is offered only in the mobile apps', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(linksSwitch()).toBeNull();
  });

  it('saves the choice', () => {
    platform.isMobileApp = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(linksSwitch()!.checked).toBe(false);

    fireEvent.click(linksSwitch()!);

    expect(saveSysSettings).toHaveBeenCalledWith({}, 'openLinksInApp', true);
  });
});

const hideButtonsSwitch = () =>
  screen
    .getByText('Hide Bookshelf Buttons')
    .closest('[data-setting-id="settings.control.hideBookshelfPageButtons"]')
    ?.querySelector('input') as HTMLInputElement | null;

describe('Settings > Behavior > Device > Hide Bookshelf Buttons', () => {
  it('is on by default', () => {
    expect(DEFAULT_SYSTEM_SETTINGS.hideBookshelfPageButtons).toBe(true);
  });

  // The library shows its e-ink buttons from the global E-Ink setting, so a
  // book with its own E-Ink value must not gate the switch.
  it('is enabled when the library is in e-ink mode but the book is not', () => {
    view.globalEink = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(hideButtonsSwitch()?.disabled).toBe(false);
  });

  it('is disabled when only the book is in e-ink mode', () => {
    view.bookEink = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(hideButtonsSwitch()?.disabled).toBe(true);
  });
});

describe('Settings > Behavior > Device > Orientation', () => {
  it('is hidden where the app cannot lock the orientation', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(screen.queryByText('Orientation')).toBeNull();
  });

  it('sits in the Device section and locks the chosen orientation', () => {
    platform.isMobileApp = true;
    platform.hasOrientationLock = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    const device = document.querySelector<HTMLElement>(
      '[data-setting-id="settings.control.device"]',
    )!;
    expect(within(device).queryByText('Orientation')).not.toBeNull();

    fireEvent.click(device.querySelector('[data-tip="Landscape"] button')!);

    expect(saveViewSettings).toHaveBeenLastCalledWith(
      {},
      'test',
      'screenOrientation',
      'landscape',
      false,
      false,
    );
    expect(lockScreenOrientation).toHaveBeenLastCalledWith({ orientation: 'landscape' });
  });
});

// #8016: the OS dictionary as the quick action, where there is one.
describe('Settings > Behavior > Annotation Tools > Quick Action', () => {
  const quickActions = () =>
    Array.from(
      document.querySelectorAll<HTMLOptionElement>(
        '[data-setting-id="settings.control.quickAction"] option',
      ),
      (option) => option.textContent,
    );

  it('offers System Dictionary where the OS has a dictionary', () => {
    platform.systemDictionary = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(quickActions()).toContain('System Dictionary');
  });

  it('leaves it out elsewhere', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(quickActions()).toContain('Dictionary');
    expect(quickActions()).not.toContain('System Dictionary');
  });
});

// View settings stay on the device they were set on, so a pen tablet can keep
// the button while a phone on the same account turns it off (#8675).
describe('Settings > Behavior > Annotation Tools > Show Instant Draw Button', () => {
  // A save applies to every open book, so one on opening the panel would
  // overwrite another open book's own value.
  it('saves nothing when the panel opens', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(saveViewSettings).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'showInstantDrawButton',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it('saves the choice when turned off', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    const toggle = screen
      .getByText('Show Instant Draw Button')
      .closest('[data-setting-id="settings.control.showInstantDrawButton"]')
      ?.querySelector('input') as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    fireEvent.click(toggle);

    expect(saveViewSettings).toHaveBeenCalledWith(
      {},
      'test',
      'showInstantDrawButton',
      false,
      false,
      false,
    );
  });
});

describe('Long Press to Select Text (#10174)', () => {
  const longPressSwitch = () =>
    screen.queryByRole('checkbox', { name: 'Long Press to Select Text' });

  it('is on, and saves turning it off for the mobile apps', () => {
    platform.isMobileApp = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect((longPressSwitch() as HTMLInputElement).checked).toBe(true);
    fireEvent.click(longPressSwitch()!);
    expect(saveViewSettings).toHaveBeenCalledWith(
      {},
      'test',
      'disableLongPressSelect',
      true,
      false,
      false,
    );
  });

  it('is not shown elsewhere', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(longPressSwitch()).toBeNull();
  });
});
