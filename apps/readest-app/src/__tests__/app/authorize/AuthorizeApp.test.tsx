// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  user: null as { email: string } | null,
  fetch: vi.fn(),
  fetchWithAuth: vi.fn(),
  navigateToLogin: vi.fn(),
}));

const QUERY = 'client_id=c1&redirect_uri=https%3A%2F%2Fai.example.com%2Fcb&state=xyz';

vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(QUERY),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => {} }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, unknown>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(options?.[name])),
}));
vi.mock('@/services/environment', async (original) => ({
  ...(await original<typeof import('@/services/environment')>()),
  getAPIBaseUrl: () => 'https://web.readest.com/api',
}));
vi.mock('@/utils/fetch', () => ({ fetchWithAuth: h.fetchWithAuth }));
vi.mock('@/utils/nav', () => ({ navigateToLogin: h.navigateToLogin }));

import AuthorizeApp from '@/app/authorize/AuthorizeApp';

const ENDPOINT = `https://web.readest.com/api/mcp/authorize?${QUERY}`;
const CANCEL = 'https://ai.example.com/cb?error=access_denied&state=xyz';
const APP = {
  name: 'Example AI',
  host: 'ai.example.com',
  path: '/cb',
  local: false,
  problem: null,
  cancel: CANCEL,
};
const leave = vi.fn();

const connectButton = () => screen.getByText('Connect') as HTMLButtonElement;
/** Connect takes no press until it has been in view for a moment. */
const pressConnect = async () => {
  await screen.findByText('Connect');
  await waitFor(() => expect(connectButton().disabled).toBe(false), { timeout: 4000 });
  fireEvent.click(connectButton());
};

beforeEach(() => {
  h.user = { email: 'reader@example.com' };
  h.fetch.mockReset().mockImplementation(async () => Response.json(APP));
  h.fetchWithAuth.mockReset();
  h.navigateToLogin.mockReset();
  leave.mockReset();
  vi.stubGlobal('fetch', h.fetch);
  window.history.pushState({}, '', `/authorize?${QUERY}`);
  vi.spyOn(window.location, 'replace').mockImplementation(leave);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AuthorizeApp', () => {
  it('says who asks, where the answer goes and which account it is', async () => {
    render(<AuthorizeApp />);
    expect(await screen.findByText('Connect Example AI to Readest')).toBeTruthy();
    // The path too: on some hosts anyone can put a page.
    expect(screen.getByText('ai.example.com').parentElement?.textContent).toBe('ai.example.com/cb');
    expect(screen.getByText('reader@example.com')).toBeTruthy();
    expect(h.fetch).toHaveBeenCalledWith(ENDPOINT);
    expect(h.fetchWithAuth).not.toHaveBeenCalled();
  });

  it('says what the app can do and what it can not', async () => {
    render(<AuthorizeApp />);
    const items = await screen.findAllByRole('listitem');
    // The mark before each line has no text, so it is named for a screen reader.
    const read = items.map(
      (item) =>
        `${item.querySelector('[aria-label]')?.getAttribute('aria-label')}: ${item.textContent}`,
    );
    expect(read).toEqual([
      'Yes: See your books and reading progress',
      'Yes: See your highlights, notes and notebooks',
      'No: Change anything in your library',
      'No: Read the full text of your books',
      'No: See your email, plan or payments',
    ]);
    expect(screen.getByText(/It sends what it reads to its provider/)).toBeTruthy();
    expect(screen.getByText(/Only connect it if you started this yourself/)).toBeTruthy();
  });

  it('Connect goes back to the app with the answer of the server', async () => {
    h.fetchWithAuth.mockResolvedValue(
      Response.json({ redirect: 'https://ai.example.com/cb?code=1' }),
    );
    render(<AuthorizeApp />);
    await pressConnect();
    await waitFor(() => expect(leave).toHaveBeenCalledWith('https://ai.example.com/cb?code=1'));
    expect(h.fetchWithAuth).toHaveBeenCalledWith(ENDPOINT, { method: 'POST' });
  });

  it('Cancel goes back without connecting anything', async () => {
    render(<AuthorizeApp />);
    fireEvent.click(await screen.findByText('Cancel'));
    expect(leave).toHaveBeenCalledWith(CANCEL);
    expect(h.fetchWithAuth).not.toHaveBeenCalled();
  });

  it('a failed Connect can be tried again', async () => {
    h.fetchWithAuth.mockRejectedValueOnce(new Error('offline'));
    render(<AuthorizeApp />);
    await pressConnect();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(connectButton().disabled).toBe(false);
    expect(leave).not.toHaveBeenCalled();
  });

  // A page can ask for a double click, and have its first press close the window
  // that covers this one: the second press then lands on Connect.
  describe('a press that was meant for something else', () => {
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    beforeEach(() => {
      vi.useFakeTimers();
      h.fetch.mockResolvedValue({ ok: true, json: async () => APP });
      h.fetchWithAuth.mockReturnValue(new Promise(() => {}));
    });

    const expectPause = async () => {
      expect(connectButton().disabled).toBe(true);
      await pass(499);
      fireEvent.click(connectButton());
      expect(h.fetchWithAuth).not.toHaveBeenCalled();
      await pass(1);
      fireEvent.click(connectButton());
      expect(h.fetchWithAuth).toHaveBeenCalledTimes(1);
    };

    it('does not connect right after the page shows', async () => {
      render(<AuthorizeApp />);
      await pass(0);
      await expectPause();
    });

    it.each([
      ['the window comes to the front', () => fireEvent.focus(window)],
      ['the tab is shown', () => fireEvent(document, new Event('visibilitychange'))],
    ])('does not connect right after %s', async (_when, come) => {
      render(<AuthorizeApp />);
      await pass(0);
      await pass(60_000);
      expect(connectButton().disabled).toBe(false);
      come();
      await pass(300);
      // Each time it happens, the wait starts again.
      come();
      await expectPause();
    });

    it('does not connect when Connect takes the place of Sign in', async () => {
      const { email } = h.user!;
      h.user = null;
      const { rerender } = render(<AuthorizeApp />);
      await pass(0);
      await pass(60_000);
      h.user = { email };
      rerender(<AuthorizeApp />);
      await expectPause();
    });

    it('Cancel works all the time', async () => {
      render(<AuthorizeApp />);
      await pass(0);
      fireEvent.click(screen.getByText('Cancel'));
      expect(leave).toHaveBeenCalledWith(CANCEL);
    });
  });

  it('signs in first', async () => {
    h.user = null;
    render(<AuthorizeApp />);
    fireEvent.click(await screen.findByText('Sign in to continue'));
    expect(h.navigateToLogin).toHaveBeenCalled();
    expect(screen.queryByText('Connect')).toBeNull();
  });

  it('says when the app is on this device, where no address proves which one it is', async () => {
    h.fetch.mockResolvedValue(Response.json({ ...APP, host: 'localhost:3118', local: true }));
    render(<AuthorizeApp />);
    expect(await screen.findByText(/goes to an app on this device/)).toBeTruthy();
  });

  it('a request of an unknown app leads nowhere', async () => {
    h.fetch.mockResolvedValue(Response.json({ error: 'Unknown app' }, { status: 400 }));
    render(<AuthorizeApp />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/does not work/);
    expect(screen.queryByRole('button')).toBeNull();
    expect(leave).not.toHaveBeenCalled();
  });

  it('a request it can not serve goes back to the app only when the user says so', async () => {
    h.fetch.mockResolvedValue(Response.json({ ...APP, problem: 'invalid_request' }));
    render(<AuthorizeApp />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/does not work/);
    expect(screen.getByText('ai.example.com')).toBeTruthy();
    expect(screen.queryByText('Connect Example AI to Readest')).toBeNull();
    expect(screen.queryByText('Connect')).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Go Back'));
    expect(leave).toHaveBeenCalledWith(CANCEL);
  });

  it('offers to try again without a connection', async () => {
    h.fetch.mockRejectedValueOnce(new TypeError('offline'));
    render(<AuthorizeApp />);
    fireEvent.click(await screen.findByText('Try Again'));
    expect(await screen.findByText('Connect')).toBeTruthy();
  });
});
