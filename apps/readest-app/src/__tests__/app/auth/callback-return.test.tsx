// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  push: vi.fn(),
  login: vi.fn(),
  limit: vi.fn(),
  session: { access_token: 't', refresh_token: 'r', user: { id: 'u1' } },
}));

vi.mock('next/navigation', () => ({ useRouter: () => h }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => h }));
vi.mock('@/libs/syncDevices', () => ({ checkSignInDeviceLimit: h.limit }));
vi.mock('@/utils/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: h.session } }),
      setSession: async () => ({ error: null }),
      getUser: async () => ({ data: { user: h.session.user } }),
    },
  },
}));

import AuthCallback from '@/app/auth/callback/page';
import { forgetSignInReturn, rememberSignInReturn } from '@/utils/signInReturn';

const REQUEST = '/authorize?client_id=c1&state=a%3Bb%20c';

beforeEach(() => {
  h.push.mockReset();
  h.limit.mockReset().mockResolvedValue(null);
  window.history.pushState({}, '', '/auth/callback');
});
afterEach(() => {
  forgetSignInReturn();
  cleanup();
});

// supabase-js usually takes the tokens from the URL before the page reads it.
it.each([
  '',
  '#access_token=t&refresh_token=r',
])('a social sign-in goes back to the AI app that asked (%s)', async (hash) => {
  window.history.pushState({}, '', `/auth/callback${hash}`);
  rememberSignInReturn(REQUEST);
  render(<AuthCallback />);
  await waitFor(() => expect(h.push).toHaveBeenCalledWith(REQUEST));
});

it('goes on to it after the device limit too', async () => {
  h.limit.mockResolvedValue({ blocked: true });
  rememberSignInReturn(REQUEST);
  render(<AuthCallback />);
  await waitFor(() =>
    expect(h.push).toHaveBeenCalledWith(`/auth?redirect=${encodeURIComponent(REQUEST)}`),
  );
});

it('any other sign-in opens the library, as before', async () => {
  render(<AuthCallback />);
  await waitFor(() => expect(h.push).toHaveBeenCalledWith('/library'));
});

it('follows no other address the cookie may hold', async () => {
  rememberSignInReturn('https://evil.example.com/authorize?');
  render(<AuthCallback />);
  await waitFor(() => expect(h.push).toHaveBeenCalledWith('/library'));
});
