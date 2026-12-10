// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  beginNeoDBWebSignIn,
  completeNeoDBWebSignIn,
  registerNeoDBApp,
  revokeNeoDBToken,
} from '@/services/neodb/neodbOAuth';

const SERVER = 'https://neodb.social';
const CLIENT = { clientId: 'cid', clientSecret: 'csecret' };

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const formOf = (index = 0) => new URLSearchParams(String(fetchMock.mock.calls[index]?.[1].body));

beforeEach(() => {
  fetchMock.mockReset();
  sessionStorage.clear();
});

describe('registerNeoDBApp', () => {
  test('registers Readest on the server for the redirect, with read and write access', async () => {
    fetchMock.mockResolvedValue(json({ client_id: 'cid', client_secret: 'csecret' }));

    await expect(registerNeoDBApp(SERVER, 'readest://neodb-auth', fetchMock)).resolves.toEqual(
      CLIENT,
    );

    expect(fetchMock.mock.calls[0]![0]).toBe(`${SERVER}/api/v1/apps`);
    const form = formOf();
    expect(form.get('client_name')).toBe('Readest');
    expect(form.get('redirect_uris')).toBe('readest://neodb-auth');
    expect(form.get('scopes')).toBe('read write');
  });
});

describe('web sign-in', () => {
  const redirectUri = () => `${window.location.origin}/neodb-callback`;

  test('sends the browser to the server and exchanges the code with the client secret', async () => {
    fetchMock.mockResolvedValueOnce(json({ client_id: 'cid', client_secret: 'csecret' }));
    const authUrl = new URL(await beginNeoDBWebSignIn(SERVER, '/reader?ids=x', fetchMock));

    expect(formOf().get('redirect_uris')).toBe(redirectUri());
    expect(authUrl.origin + authUrl.pathname).toBe(`${SERVER}/oauth/authorize`);
    expect(authUrl.searchParams.get('client_id')).toBe('cid');
    expect(authUrl.searchParams.get('redirect_uri')).toBe(redirectUri());
    expect(authUrl.searchParams.get('scope')).toBe('read write');
    const state = authUrl.searchParams.get('state');
    expect(state).toBeTruthy();

    fetchMock.mockResolvedValueOnce(json({ access_token: 'AT', token_type: 'Bearer' }));
    await expect(completeNeoDBWebSignIn(`?code=CODE&state=${state}`, fetchMock)).resolves.toEqual({
      server: SERVER,
      accessToken: 'AT',
      client: CLIENT,
      returnPath: '/reader?ids=x',
    });

    expect(fetchMock.mock.calls[1]![0]).toBe(`${SERVER}/oauth/token`);
    const form = formOf(1);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('CODE');
    expect(form.get('client_id')).toBe('cid');
    expect(form.get('client_secret')).toBe('csecret');
    expect(form.get('redirect_uri')).toBe(redirectUri());
  });

  test('refuses a return whose state is not the one it sent, and only once', async () => {
    fetchMock.mockResolvedValueOnce(json({ client_id: 'cid', client_secret: 'csecret' }));
    const state = new URL(
      await beginNeoDBWebSignIn(SERVER, '/library', fetchMock),
    ).searchParams.get('state');

    await expect(completeNeoDBWebSignIn('?code=CODE&state=forged', fetchMock)).rejects.toThrow(
      'The sign-in didn’t finish. Start it again from Settings.',
    );
    // The pending sign-in was spent by the forged return.
    await expect(completeNeoDBWebSignIn(`?code=CODE&state=${state}`, fetchMock)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('reports a denied authorization', async () => {
    fetchMock.mockResolvedValueOnce(json({ client_id: 'cid', client_secret: 'csecret' }));
    await beginNeoDBWebSignIn(SERVER, '/library', fetchMock);

    await expect(completeNeoDBWebSignIn('?error=access_denied', fetchMock)).rejects.toThrow(
      /access_denied/,
    );
  });
});

describe('revokeNeoDBToken', () => {
  test('revokes the token with the app that signed in, and never throws', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await revokeNeoDBToken(SERVER, CLIENT, 'AT', fetchMock);

    expect(fetchMock.mock.calls[0]![0]).toBe(`${SERVER}/oauth/revoke`);
    const form = formOf();
    expect(form.get('token')).toBe('AT');
    expect(form.get('client_id')).toBe('cid');
    expect(form.get('client_secret')).toBe('csecret');

    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await expect(revokeNeoDBToken(SERVER, CLIENT, 'AT', fetchMock)).resolves.toBeUndefined();
  });
});
