// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  apps: [] as { id: string; name: string; host: string; created_at: string }[],
  requestApps: vi.fn(),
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
// The page asks for the key and for the connected apps, in either order.
vi.mock('@/utils/fetch', () => ({
  fetchWithAuth: async (url: string, init: RequestInit) => {
    if (!url.includes('/mcp/apps')) return h.fetchWithAuth(url, init);
    await h.requestApps(url, init.method);
    return Response.json({ apps: h.apps });
  },
}));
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
  h.requestApps.mockReset();
  h.apps = [];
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
    // The apps answer with Yes and No, so the text has to ask which change to make.
    expect(h.ask).toHaveBeenCalledWith(
      `${name} the key? Apps that use the current key will lose access.`,
    );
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

  test.each([
    'Replace',
    'Delete',
  ])('when the reply to %s is lost, drops the key, which may not work any more', async (name) => {
    answer({ created_at: null });
    answer({ key: KEY, created_at: MADE });
    render(<MCPForm onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Key' }));
    fireEvent.click(await screen.findByRole('button', { name }));
    h.fetchWithAuth.mockRejectedValueOnce(new Error('connection lost'));

    expect(await screen.findByRole('button', { name: 'Try Again' })).toBeTruthy();
    expect(button('Copy API Key')).toBeNull();
    expect(button(name)).toBeNull();
  });

  test('after a failed lookup offers to try again, not a new key', async () => {
    h.fetchWithAuth.mockRejectedValueOnce(new Error('offline'));
    render(<MCPForm onBack={() => {}} />);
    const retry = await screen.findByRole('button', { name: 'Try Again' });
    expect(h.dispatch).toHaveBeenCalled();
    expect(button('Create Key')).toBeNull();

    answer({ created_at: null });
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Create Key' })).toBeTruthy();
    expect(methods()).toEqual(['GET', 'GET']);
    expect(button('Try Again')).toBeNull();
  });

  test.each([
    ['signing out', null],
    ['switching accounts', { id: 'u2' }],
  ])('%s takes the key off the page', async (_name, next) => {
    answer({ created_at: null });
    answer({ key: KEY, created_at: MADE });
    const { rerender } = render(<MCPForm onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Key' }));
    await screen.findByRole('button', { name: 'Copy API Key' });

    if (next) answer({ created_at: null });
    h.user = next;
    rerender(<MCPForm onBack={() => {}} />);
    expect(
      await screen.findByRole('button', { name: next ? 'Create Key' : 'Sign in' }),
    ).toBeTruthy();
    expect(button('Copy API Key')).toBeNull();
    expect(button('Copy mcp.json')).toBeNull();
    expect(button('Replace')).toBeNull();
  });

  test('an answer for the previous account is not shown to the next one', async () => {
    let reply = (_response: Response) => {};
    answer({ created_at: null });
    h.fetchWithAuth.mockReturnValueOnce(new Promise<Response>((resolve) => (reply = resolve)));
    const { rerender } = render(<MCPForm onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Key' }));

    answer({ created_at: null });
    h.user = { id: 'u2' };
    rerender(<MCPForm onBack={() => {}} />);
    await act(async () => reply(Response.json({ key: KEY, created_at: MADE })));
    expect(button('Create Key')).toBeTruthy();
    expect(button('Copy API Key')).toBeNull();
  });

  test('says what AI apps can and cannot read, before there is a key or a sign-in', () => {
    h.user = null;
    render(<MCPForm onBack={() => {}} />);
    const listAfter = (title: string) =>
      [...screen.getByText(title).parentElement!.querySelectorAll('li')].map(
        (li) => li.textContent,
      );
    // The fields of docs/mcp.md, which mcp-route.test.ts compares with the server.
    expect(listAfter('AI apps can read')).toEqual([
      'Books: title, author, format, file fingerprint, group, reading status, progress, and the dates added and last read or changed',
      'Book details: subtitle, publisher, publication date, language, identifier, subjects, series and description',
      'Highlights and text copied to the notebook: the passage, your note, color, page, position and date',
      'The notebook of each book, and how many highlights, notes and bookmarks it has',
    ]);
    expect(listAfter('AI apps cannot read')).toEqual([
      'Book files, covers and any other text of your books',
      'Bookmarks, drawings, form entries and deleted items',
      'Reading statistics, vocabulary and settings',
      'Your email address, plan and connected services',
    ]);
  });

  test.each([
    // As fetch and fetchWithAuth reject.
    [new TypeError('Failed to fetch'), 'Please check your connection and try again.'],
    [new Error('Something went wrong'), 'An error occurred'],
  ])('blames the connection only when it failed: %s', async (error, message) => {
    h.fetchWithAuth.mockRejectedValueOnce(error);
    render(<MCPForm onBack={() => {}} />);
    await waitFor(() =>
      expect(h.dispatch).toHaveBeenCalledWith('toast', { message, type: 'error' }),
    );
  });

  test('says when copying failed, as the key is shown only once', async () => {
    answer({ created_at: null });
    answer({ key: KEY, created_at: MADE });
    render(<MCPForm onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Key' }));
    h.copy.mockResolvedValueOnce(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy API Key' }));
    await waitFor(() =>
      expect(h.dispatch).toHaveBeenCalledWith('toast', {
        message: 'Could not copy to clipboard',
        type: 'error',
      }),
    );
  });

  test('signed out, asks to sign in and requests nothing', () => {
    h.user = null;
    render(<MCPForm onBack={() => {}} />);
    expect(button('Sign in')).toBeTruthy();
    expect(h.fetchWithAuth).not.toHaveBeenCalled();
  });

  describe('connected apps', () => {
    const GEMINI = { id: 'g1', name: 'Gemini', host: 'google.example', created_at: MADE };
    const CLAUDE = { id: 'g2', name: 'Claude', host: 'claude.example', created_at: MADE };

    test('are listed with their address, and no list is shown without any', async () => {
      answer({ created_at: null });
      const { unmount } = render(<MCPForm onBack={() => {}} />);
      await screen.findByRole('button', { name: 'Create Key' });
      expect(screen.queryByText('Connected Apps')).toBeNull();
      unmount();

      h.apps = [GEMINI, CLAUDE];
      answer({ created_at: null });
      render(<MCPForm onBack={() => {}} />);
      expect(await screen.findByText('Gemini')).toBeTruthy();
      expect(screen.getByText('google.example')).toBeTruthy();
      expect(screen.getByText('Claude')).toBeTruthy();
    });

    test('Disconnect asks first, and cuts off that app only', async () => {
      h.apps = [GEMINI, CLAUDE];
      answer({ created_at: null });
      render(<MCPForm onBack={() => {}} />);
      h.ask.mockResolvedValueOnce(false);
      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect Gemini' }));
      await waitFor(() =>
        expect(h.ask).toHaveBeenCalledWith(
          'Disconnect Gemini? It will lose access to your library.',
        ),
      );
      expect(h.requestApps.mock.calls.map(([, method]) => method)).toEqual(['GET']);

      fireEvent.click(button('Disconnect Gemini')!);
      await waitFor(() => expect(screen.queryByText('Gemini')).toBeNull());
      expect(h.requestApps).toHaveBeenLastCalledWith(
        'https://web.readest.com/api/mcp/apps/g1',
        'DELETE',
      );
      expect(screen.getByText('Claude')).toBeTruthy();
    });

    test('can be loaded again when that failed, as they could not be disconnected', async () => {
      h.apps = [GEMINI];
      answer({ created_at: null });
      h.requestApps.mockRejectedValueOnce(new TypeError('offline'));
      render(<MCPForm onBack={() => {}} />);
      await screen.findByRole('button', { name: 'Create Key' });
      fireEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
      expect(await screen.findByText('Gemini')).toBeTruthy();
      expect(button('Try Again')).toBeNull();
      expect(methods()).toEqual(['GET']);
    });

    test('an app that could not be disconnected stays listed', async () => {
      h.apps = [GEMINI];
      answer({ created_at: null });
      render(<MCPForm onBack={() => {}} />);
      const disconnect = await screen.findByRole('button', { name: 'Disconnect Gemini' });
      h.requestApps.mockRejectedValueOnce(new Error('boom'));
      fireEvent.click(disconnect);
      await waitFor(() => expect(h.dispatch).toHaveBeenCalled());
      expect(screen.getByText('Gemini')).toBeTruthy();
    });
  });
});
