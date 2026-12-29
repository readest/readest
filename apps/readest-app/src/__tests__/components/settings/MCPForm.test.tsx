// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  fetchWithAuth: vi.fn(),
  ask: vi.fn(),
  copy: vi.fn(async (_text: string) => true),
  dispatch: vi.fn(),
}));

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { ask: h.ask } }) }));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => ({}) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => translate }));
vi.mock('@/services/environment', async (original) => ({
  ...(await original<typeof import('@/services/environment')>()),
  getAPIBaseUrl: () => 'https://web.readest.com/api',
}));
vi.mock('@/utils/fetch', () => ({ fetchWithAuth: h.fetchWithAuth }));
vi.mock('@/utils/clipboard', () => ({ writeTextToClipboard: h.copy }));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: h.dispatch } }));

import MCPForm from '@/components/settings/integrations/MCPForm';

const translate = (key: string, options?: Record<string, unknown>) =>
  key.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(options?.[name]));
const KEY = 'readest_abc';
const MADE = '2026-10-02T03:00:00Z';
const answer = (body: unknown) => h.fetchWithAuth.mockResolvedValueOnce(Response.json(body));
const methods = () => h.fetchWithAuth.mock.calls.map(([, init]) => init.method);
const button = (name: string) => screen.queryByRole('button', { name });

beforeEach(() => {
  h.user = { id: 'u1' };
  h.fetchWithAuth.mockReset();
  h.ask.mockReset().mockResolvedValue(true);
  h.copy.mockClear();
  h.dispatch.mockClear();
});
afterEach(cleanup);

describe('MCPForm', () => {
  test('makes a key, and copies it with a ready configuration', async () => {
    answer({ created_at: null });
    answer({ key: KEY, created_at: MADE });
    render(<MCPForm onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Key' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Copy API Key' }));
    expect(h.copy).toHaveBeenLastCalledWith(KEY);
    fireEvent.click(button('Copy mcp.json')!);
    expect(JSON.parse(h.copy.mock.lastCall![0])).toEqual({
      mcpServers: {
        readest: {
          type: 'http',
          url: 'https://web.readest.com/api/mcp',
          headers: { Authorization: `Bearer ${KEY}` },
        },
      },
    });
    expect(h.fetchWithAuth.mock.calls[1]![0]).toBe('https://web.readest.com/api/mcp/key');
    // The first key replaces nothing, so nothing is asked.
    expect(h.ask).not.toHaveBeenCalled();
  });

  test('shows when an existing key was made, without offering to copy it', async () => {
    answer({ created_at: MADE });
    render(<MCPForm onBack={() => {}} />);
    expect(await screen.findByText(/^Created on .*2026/)).toBeTruthy();
    expect(button('Create Key')).toBeNull();
    expect(button('Copy API Key')).toBeNull();
    expect(button('Copy mcp.json')).toBeNull();
  });

  test.each([
    ['Replace', 'POST'],
    ['Delete', 'DELETE'],
  ])('%s asks first, as connected apps stop working', async (name, method) => {
    answer({ created_at: MADE });
    render(<MCPForm onBack={() => {}} />);
    h.ask.mockResolvedValueOnce(false);
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(h.ask).toHaveBeenCalledTimes(1));
    expect(methods()).toEqual(['GET']);

    answer(method === 'POST' ? { key: KEY, created_at: MADE } : { created_at: null });
    fireEvent.click(button(name)!);
    await waitFor(() => expect(methods()).toEqual(['GET', method]));
    expect(
      await screen.findByRole('button', {
        name: method === 'POST' ? 'Copy API Key' : 'Create Key',
      }),
    ).toBeTruthy();
  });

  test('does not offer a new key while it cannot tell whether one exists', async () => {
    h.fetchWithAuth.mockRejectedValueOnce(new Error('offline'));
    render(<MCPForm onBack={() => {}} />);
    await waitFor(() => expect(h.dispatch).toHaveBeenCalled());
    expect(button('Create Key')).toBeNull();
  });

  test('signed out, asks to sign in and requests nothing', () => {
    h.user = null;
    render(<MCPForm onBack={() => {}} />);
    expect(button('Sign in')).toBeTruthy();
    expect(h.fetchWithAuth).not.toHaveBeenCalled();
  });
});
