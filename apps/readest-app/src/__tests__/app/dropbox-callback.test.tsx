// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { replace, dispatch, exchangeCode, persistCloudProviderEnabled } = vi.hoisted(() => ({
  replace: vi.fn(),
  dispatch: vi.fn(),
  exchangeCode: vi.fn(),
  persistCloudProviderEnabled: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch } }));
vi.mock('@/services/sync/providers/oauth/tokenEndpoint', () => ({ exchangeCode }));
vi.mock('@/services/sync/providers/dropbox/dropboxAuth', () => ({
  resolveDropboxAccountLabel: async () => 'reader@example.com',
}));
vi.mock('@/components/settings/integrations/cloudSync', () => ({
  persistCloudProviderEnabled,
}));

import DropboxCallback from '@/app/dropbox-callback/page';

beforeEach(() => {
  exchangeCode.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: 0 });
  persistCloudProviderEnabled.mockResolvedValue({});
  sessionStorage.setItem('dropbox_web_oauth_state', 's1');
  sessionStorage.setItem('dropbox_web_oauth_verifier', 'v1');
  sessionStorage.setItem('dropbox_web_oauth_return', '/library');
  window.history.replaceState(null, '', '/dropbox-callback?code=c1&state=s1');
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

describe('/dropbox-callback', () => {
  test('connects once and returns to the starting page under Strict Mode', async () => {
    // Dev runs effects twice. The second run must not consume the already
    // cleared stash, fail the state check and send the user to `/`.
    render(
      <StrictMode>
        <DropboxCallback />
      </StrictMode>,
    );

    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls).toEqual([['/library']]);
    expect(exchangeCode).toHaveBeenCalledTimes(1);
    expect(persistCloudProviderEnabled).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
  });
});
