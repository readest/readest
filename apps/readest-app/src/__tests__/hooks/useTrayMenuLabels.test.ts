// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { initReactI18next } from 'react-i18next';
import i18n from '@/i18n/i18n';
import { useTrayMenuLabels } from '@/hooks/useTrayMenuLabels';

const platform = vi.hoisted(() => ({ isWindowsApp: true }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isWindowsApp: platform.isWindowsApp } }),
}));
// Like the app's instance at first render: initialized for plain `t`, but not
// yet registered with react-i18next (src/i18n/i18n.ts does that only after
// importing its HTTP backend).
vi.mock('@/i18n/i18n', async () => {
  const { default: i18next } = await import('i18next');
  const instance = i18next.createInstance();
  await instance.init({
    lng: 'en',
    resources: {
      en: { translation: {} },
      fr: {
        translation: { 'Show Readest': 'Afficher Readest', 'Quit Readest': 'Quitter Readest' },
      },
    },
    keySeparator: false,
    nsSeparator: false,
  });
  return { default: instance };
});

afterEach(cleanup);

beforeEach(async () => {
  vi.mocked(invoke).mockClear();
  platform.isWindowsApp = true;
  await i18n.changeLanguage('en');
});

describe('useTrayMenuLabels (#8727)', () => {
  it('survives rendering in Providers before react-i18next is ready', () => {
    const { rerender } = renderHook(() => useTrayMenuLabels());
    initReactI18next.init(i18n);
    // A hook that changed its hook count here crashed the whole app on launch.
    expect(() => rerender()).not.toThrow();
    expect(invoke).toHaveBeenCalledWith('set_tray_labels', {
      show: 'Show Readest',
      quit: 'Quit Readest',
    });
  });

  it('sends the labels again in the new UI language', async () => {
    renderHook(() => useTrayMenuLabels());
    await act(() => i18n.changeLanguage('fr'));
    expect(invoke).toHaveBeenLastCalledWith('set_tray_labels', {
      show: 'Afficher Readest',
      quit: 'Quitter Readest',
    });
  });

  it('does nothing outside the Windows app', async () => {
    platform.isWindowsApp = false;
    renderHook(() => useTrayMenuLabels());
    await act(() => i18n.changeLanguage('fr'));
    expect(invoke).not.toHaveBeenCalled();
  });
});
