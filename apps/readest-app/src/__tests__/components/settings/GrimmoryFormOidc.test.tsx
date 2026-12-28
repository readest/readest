// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { GrimmorySettings, SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  isTauri: true,
  configs: [] as unknown[],
  signInWithOidc: vi.fn(),
  loadSession: vi.fn(),
  clearSession: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-os', () => ({ type: vi.fn(async () => 'linux') }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation:
    () =>
    (key: string, vars: Record<string, string> = {}) =>
      key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => vars[name] ?? ''),
}));
vi.mock('@/services/environment', async (original) => ({
  ...(await original<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => h.isTauri,
}));
vi.mock('@/services/grimmory/GrimmoryClient', async (original) => ({
  ...(await original<typeof import('@/services/grimmory/GrimmoryClient')>()),
  GrimmoryClient: vi.fn(function (config: unknown) {
    h.configs.push(config);
    return { signInWithOidc: h.signInWithOidc };
  }),
}));
vi.mock('@/services/grimmory/grimmoryOidc', async (original) => ({
  ...(await original<typeof import('@/services/grimmory/grimmoryOidc')>()),
  loadGrimmorySession: h.loadSession,
  clearGrimmorySession: h.clearSession,
}));

import GrimmoryForm from '@/components/settings/integrations/GrimmoryForm';

const renderForm = (grimmory: Partial<GrimmorySettings> = {}) => {
  useSettingsStore.setState({
    settings: {
      grimmory: { enabled: false, serverUrl: '', username: '', password: '', ...grimmory },
    } as unknown as SystemSettings,
    saveSettings: vi.fn(async () => {}),
  } as never);
  render(<GrimmoryForm onBack={vi.fn()} />);
};
const button = (name: string) => screen.queryByRole('button', { name }) as HTMLButtonElement;
const stored = () => useSettingsStore.getState().settings.grimmory;
const oidc = { serverUrl: 'https://books.example.com', username: 'alice' };

beforeEach(() => {
  h.isTauri = true;
  h.configs = [];
  h.signInWithOidc.mockResolvedValue('alice');
  h.loadSession.mockResolvedValue({});
  h.clearSession.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('GrimmoryForm OIDC sign-in', () => {
  test('needs only the server, and leaves the synced address, username and password alone', async () => {
    renderForm();
    expect(button('Sign in with OIDC').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://books.example.com/' },
    });
    fireEvent.click(button('Sign in with OIDC'));

    await screen.findByText('Sync as alice');
    expect(h.configs).toEqual([
      expect.objectContaining({ serverUrl: 'https://books.example.com', password: '' }),
    ]);
    expect(stored()).toMatchObject({
      enabled: true,
      oidc,
      serverUrl: '',
      username: '',
      password: '',
    });
  });

  test('names the redirect address to register', () => {
    renderForm();
    expect(screen.getByText(/readest:\/\/grimmory-auth/)).toBeTruthy();
  });

  test('is not offered on the web, which has no such address to come back to', () => {
    h.isTauri = false;
    renderForm();
    expect(button('Sign in with OIDC')).toBeNull();
    expect(screen.queryByText(/readest:\/\/grimmory-auth/)).toBeNull();
    expect(button('Connect')).toBeTruthy();
  });

  test('says why it failed and can be tried again', async () => {
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    h.signInWithOidc.mockRejectedValue(new Error('Invalid redirect URI'));
    renderForm({ serverUrl: 'https://books.example.com' });
    fireEvent.click(button('Sign in with OIDC'));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({ message: 'Failed to connect: Invalid redirect URI' }),
      ),
    );
    expect(stored().enabled).toBe(false);
    await waitFor(() => expect(button('Sign in with OIDC').disabled).toBe(false));
  });

  test('Disconnect forgets the tokens and the account', async () => {
    renderForm({ enabled: true, oidc });
    fireEvent.click(button('Disconnect'));
    await waitFor(() => expect(button('Connect')).toBeTruthy());
    expect(h.clearSession).toHaveBeenCalledTimes(1);
    expect(stored()).toMatchObject({ enabled: false, oidc: undefined });
  });

  test('offers Reconnect once the sign-in has expired, for the same server', async () => {
    h.loadSession.mockResolvedValue(null);
    renderForm({ enabled: true, oidc });
    let finish = (_username: string) => {};
    h.signInWithOidc.mockReturnValue(new Promise<string>((resolve) => (finish = resolve)));
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
    // A sign-in under way would connect the account again after a Disconnect.
    await waitFor(() => expect(button('Disconnect').disabled).toBe(true));

    h.loadSession.mockResolvedValue({});
    finish('alice2');
    await screen.findByText('Sync as alice2');
    await waitFor(() => expect(button('Disconnect').disabled).toBe(false));
    expect(button('Reconnect')).toBeNull();
    expect(h.loadSession).toHaveBeenLastCalledWith('https://books.example.com|alice2');
    expect(h.configs).toEqual([
      expect.objectContaining({ serverUrl: 'https://books.example.com' }),
    ]);
  });

  test('offers no Reconnect while the sign-in works', async () => {
    renderForm({ enabled: true, oidc });
    await waitFor(() => expect(h.loadSession).toHaveBeenCalled());
    expect(button('Reconnect')).toBeNull();
  });
});
