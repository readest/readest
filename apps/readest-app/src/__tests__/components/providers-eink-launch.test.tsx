import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Providers from '@/components/Providers';

const h = vi.hoisted(() => {
  const settings = {
    globalViewSettings: { isEink: false, uiLanguage: 'en' },
    telemetryEnabled: false,
  };
  return {
    settings,
    applyBackgroundTexture: vi.fn(),
    env: {
      envConfig: {},
      appService: {
        hasKeyboard: true,
        exists: async () => true,
        saveSettings: async () => {},
        loadSettings: vi.fn(async () => settings),
      },
    },
  };
});

vi.mock('@/context/EnvContext', () => ({ useEnv: () => h.env }));
vi.mock('@/store/themeStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/themeStore')>()),
  initSystemThemeListener: vi.fn(),
}));
vi.mock('@/hooks/useBackgroundTexture', () => ({
  useBackgroundTexture: () => h,
}));
vi.mock('@/hooks/useSafeAreaInsets', () => ({ useSafeAreaInsets: vi.fn() }));
vi.mock('@/hooks/useSettingsSync', () => ({ useSettingsSync: vi.fn() }));
vi.mock('@/services/sync/replicaSettingsSync', () => ({ initSettingsSync: vi.fn() }));
// Only the boot effect is under test, not the app shell around it.
vi.mock('@/context/PHContext', () => ({ CSPostHogProvider: () => null, initPostHog: vi.fn() }));

const root = document.documentElement;

// The native shell marks an e-ink device's page before any script of ours runs.
beforeEach(() => root.setAttribute('data-eink', 'true'));
afterEach(() => {
  cleanup();
  root.removeAttribute('data-eink');
});

it.each([true, false])('ends in the e-ink mode the settings hold (%s)', async (isEink) => {
  h.settings.globalViewSettings.isEink = isEink;
  h.settings.telemetryEnabled = false;
  render(<Providers>{null}</Providers>);
  await waitFor(() => expect(document.body.classList.contains('no-transitions')).toBe(isEink));
  await waitFor(() => expect(root.getAttribute('data-eink')).toBe(String(isEink)));
});
