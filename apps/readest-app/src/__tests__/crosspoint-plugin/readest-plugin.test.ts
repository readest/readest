// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// The CrossPoint SD plugin in apps/readest-crosspoint-plugin: plugin.js runs in
// the reader's web settings page, device.json is interpreted by the firmware.
const PLUGIN_DIR = resolve(__dirname, '../../../../readest-crosspoint-plugin/readest');
const read = (file: string) => readFileSync(resolve(PLUGIN_DIR, file), 'utf8');
const deviceJson = JSON.parse(read('device.json'));

interface PluginApi {
  name: string;
  dir?: string;
  relay: ReturnType<typeof vi.fn>;
  writeFile: ReturnType<typeof vi.fn>;
  fetchToSd: ReturnType<typeof vi.fn>;
  pluginFile: (file: string) => string;
}

// The firmware fills device.json templates by plain substitution, no escaping.
const fill = (template: string, vars: Record<string, string>) =>
  Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), template);

const decodeBase64Json = (b64: string) =>
  JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));

const API = 'https://web.readest.com/api/crosspoint';
// Device sign-in, shared with KOReader and Readest's own QR code sign-in.
const SIGN_IN = 'https://web.readest.com/api/auth/device';
const TOKEN_FILE = deviceJson.token.file;
const ACCOUNT_FILE = '/.crosspoint/readest-account.json';
const EMAIL = 'reader@example.com';
const CODE = {
  device_code: 'dc',
  user_code: 'BCDF-GHJK',
  verification_uri: 'https://web.readest.com/link',
  verification_uri_complete: 'https://web.readest.com/link?code=BCDF-GHJK',
  expires_in: 600,
  interval: 0.001,
};
const KEY = { access_token: 'device-key', token_type: 'bearer', id: 'new-key-id', username: EMAIL };

// Readest releases, as the release job publishes them: latest.json names the
// version and each release carries the plugin zip, which holds the readest/
// folder that goes on the SD card.
const RELEASES = 'https://download.readest.com/releases';
const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
const RELEASE_ZIP: Record<string, string | null> = {
  'readest/': null,
  'readest/manifest.json': '{"title":"Readest","version":"0.12.11"}',
  'readest/plugin.js': 'CrossPoint.registerPlugin(() => {});',
  'readest/device.json': '{"title":"Readest"}',
  'readest/README.md': '# Readest plugin for CrossPoint',
};
// The JSZip the device web server ships, as far as the update uses it.
const fakeJsZip = {
  loadAsync: vi.fn(async (_data: ArrayBuffer) => ({
    files: Object.fromEntries(
      Object.entries(RELEASE_ZIP).map(([name, content]) => [
        name,
        { name, dir: content === null, async: async () => btoa(content ?? '') },
      ]),
    ),
  })),
};

let container: HTMLElement;
let api: PluginApi;
// The reader's web API: GET /api/settings reports these, POST /api/settings is recorded.
let deviceSettings: Record<string, unknown>;
let settingsPosts: Record<string, unknown>[];
let settingsPostStatus: number;
// Relayed requests, file writes and settings posts, in order.
let log: string[];
// The version in the installed plugin's manifest.json.
let installedVersion: string;
// The reader's /vocabulary.jsonl; null when it saved no lookups.
let vocabularyFile: string | null;

const mount = async (account: unknown = null) => {
  const sink = log;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/plugin?name=readest&file=manifest.json') {
        return new Response(JSON.stringify({ title: 'Readest', version: installedVersion }));
      }
      if (url === `/download?path=${encodeURIComponent('/vocabulary.jsonl')}`) {
        return vocabularyFile === null
          ? new Response('Item not found', { status: 404 })
          : new Response(vocabularyFile);
      }
      if (url.startsWith('/download') && url.endsWith(encodeURIComponent('/update.zip'))) {
        return new Response(ZIP_BYTES);
      }
      if (url === '/delete' && init?.method === 'POST') {
        sink.push(`delete ${new URLSearchParams(String(init.body)).get('path')}`);
        return new Response('Deleted');
      }
      if (url.startsWith('/download')) {
        return account ? new Response(JSON.stringify(account)) : new Response('', { status: 404 });
      }
      if (url === '/api/settings' && init?.method === 'POST') {
        sink.push('settings');
        settingsPosts.push(JSON.parse(String(init.body)));
        return new Response('Applied', { status: settingsPostStatus });
      }
      if (url === '/api/settings') {
        const items = Object.entries(deviceSettings).map(([key, value]) => ({ key, value }));
        return new Response(JSON.stringify(items));
      }
      return new Response('', { status: 404 });
    }),
  );
  let render: (c: HTMLElement, a: PluginApi) => Promise<void> = async () => {};
  vi.stubGlobal('CrossPoint', {
    registerPlugin: (fn: typeof render) => {
      render = fn;
    },
  });
  new Function(read('plugin.js'))();
  await render(container, api);
};

const field = (name: string) => container.querySelector(`[name="${name}"]`) as HTMLInputElement;
const shown = (el: Element | null) => (el as HTMLElement | null)?.style.display !== 'none';
const statusText = () => container.querySelector('[data-status]')?.textContent ?? '';
const relayCalls = (method: string, path = '', base = API) =>
  api.relay.mock.calls.filter(([m, url]) => m === method && String(url).startsWith(base + path));
// The last content written to each file.
const files = () =>
  Object.fromEntries(
    api.writeFile.mock.calls.map(([path, b64]) => [
      path as string,
      decodeBase64Json(b64 as string),
    ]),
  );

const json = (status: number, body: unknown) => ({
  status,
  body: JSON.stringify(body),
  headers: [],
});

const PENDING = json(400, { error: 'authorization_pending' });

// Answers relayed requests the way Readest does. By default the code is
// approved on the second poll and revocations succeed.
const readest = ({
  token = (poll: number) => (poll ? json(200, KEY) : PENDING),
  revokeStatus = 200,
  vocabulary = () => json(200, { words: 1 }),
}: {
  token?: (poll: number) => unknown;
  revokeStatus?: number;
  vocabulary?: (request: number) => unknown;
} = {}) => {
  // Logs into this test's array even if a request outlives the test.
  const sink = log;
  let polls = 0;
  let sends = 0;
  api.relay.mockImplementation(async (method: string, url: string) => {
    sink.push(`${method} ${url.replace(API, '')}`);
    if (url === `${SIGN_IN}/code`) return json(200, CODE);
    if (url === `${SIGN_IN}/token`) return token(polls++);
    if (url === `${API}/vocabulary`) return vocabulary(sends++);
    if (method === 'DELETE') return json(revokeStatus, { revoked: revokeStatus === 200 });
    return json(404, {});
  });
};

// Clicking Sign in disables it until the whole sign-in has finished.
const signIn = async (done = `Signed in as ${EMAIL}.`) => {
  field('signin').click();
  expect(field('signin').disabled).toBe(true);
  await vi.waitFor(() => expect(field('signin').disabled).toBe(false));
  expect(statusText()).toBe(done);
};

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  const sink: string[] = (log = []);
  api = {
    name: 'readest',
    relay: vi.fn(),
    writeFile: vi.fn(async (path: string) => {
      sink.push(`write ${path}`);
      return {};
    }),
    fetchToSd: vi.fn(async (url: string, dest: string) => {
      sink.push(`fetch ${url} -> ${dest}`);
      return { status: 200, bytes: ZIP_BYTES.length, complete: true };
    }),
    pluginFile: (file: string) => `/plugin?name=readest&file=${file}`,
  };
  installedVersion = '0.12.10';
  vocabularyFile = null;
  localStorage.clear();
  vi.stubGlobal('JSZip', fakeJsZip);
  deviceSettings = {};
  settingsPosts = [];
  settingsPostStatus = 200;
});

afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

describe('Readest CrossPoint plugin', () => {
  it('signs in with a code approved on the Readest web app and stores only the reader’s key', async () => {
    let approved = false;
    readest({ token: () => (approved ? json(200, KEY) : PENDING) });
    await mount();
    expect(statusText()).toBe('Not signed in.');
    field('signin').click();

    await vi.waitFor(() => expect(statusText()).toBe('Waiting for approval…'));
    const link = container.querySelector('[data-link]') as HTMLAnchorElement;
    expect(link.href).toBe(CODE.verification_uri_complete);
    expect(link.textContent).toBe(CODE.verification_uri);
    expect(container.querySelector('[data-user-code]')?.textContent).toBe('BCDF-GHJK');

    approved = true;
    await vi.waitFor(() => expect(statusText()).toBe(`Signed in as ${EMAIL}.`));
    expect((container.querySelector('[data-code]') as HTMLElement).hidden).toBe(true);
    expect(api.relay).toHaveBeenCalledWith(
      'POST',
      `${SIGN_IN}/token`,
      { 'Content-Type': 'application/json' },
      JSON.stringify({ device_code: 'dc' }),
    );
    // Nothing account-level reaches the card: only the key and who it belongs to.
    expect(files()).toEqual({
      [TOKEN_FILE]: { access_token: 'device-key' },
      [ACCOUNT_FILE]: { username: EMAIL, keyId: 'new-key-id', revoke: [] },
    });
  });

  it('points the reader’s KOReader Sync at Readest with the key', async () => {
    readest();
    await mount();
    // KOReader Sync isn't set up on the reader, so progress sync is on by default.
    expect(field('kosync').checked).toBe(true);
    await signIn();
    expect(settingsPosts).toEqual([
      {
        koServerUrl: API,
        koUsername: EMAIL, // a label: the key alone authenticates
        koPassword: 'device-key',
        koMatchMethod: 1, // Binary: Readest identifies books by partial MD5
        koSyncBehavior: 1, // Smart
        // Title and authors let Readest place a copy CrossPoint rewrote on
        // upload ("Optimize EPUB"), whose partial MD5 no longer matches.
        koSendMetadata: 1,
      },
    ]);
  });

  it('asks before replacing a KOReader Sync server set up on the reader', async () => {
    readest();
    deviceSettings = { koServerUrl: 'https://sync.koreader.rocks', koUsername: 'me' };
    await mount();
    expect(field('kosync').checked).toBe(false);
    expect(container.textContent).toContain('replaces https://sync.koreader.rocks');

    await signIn();
    expect(settingsPosts).toEqual([]);
    expect(files()[TOKEN_FILE]).toEqual({ access_token: 'device-key' });
  });

  it('replaces that server when the user opts in', async () => {
    readest();
    deviceSettings = { koServerUrl: 'https://sync.koreader.rocks', koUsername: 'me' };
    await mount();
    field('kosync').checked = true;
    await signIn();
    expect(settingsPosts).toEqual([expect.objectContaining({ koServerUrl: API })]);
  });

  it('turns Readest progress sync off when signing in again with it unchecked', async () => {
    readest();
    deviceSettings = { koServerUrl: API, koUsername: EMAIL };
    await mount({ username: EMAIL, keyId: 'old-key-id' });
    // Readest is already the reader's sync server, so nothing is "replaced".
    expect(field('kosync').checked).toBe(true);
    expect(container.textContent).not.toContain('replaces');

    field('kosync').checked = false;
    await signIn();
    expect(settingsPosts).toEqual([{ koServerUrl: '', koUsername: '', koPassword: '' }]);
  });

  it('revokes the key it replaces only once the new one is in place', async () => {
    readest();
    await mount({ username: 'old@example.com', keyId: 'old-key-id' });
    await signIn();
    expect(relayCalls('DELETE')).toEqual([['DELETE', `${API}/keys/old-key-id`, {}, '']]);
    expect(log.indexOf('DELETE /keys/old-key-id')).toBeGreaterThan(log.indexOf('settings'));
  });

  it('keeps keys it could not revoke and retries them at sign-out', async () => {
    readest({ revokeStatus: 500 });
    await mount({ username: EMAIL, keyId: 'old-key-id' });
    await signIn();
    expect(files()[ACCOUNT_FILE]).toEqual({
      username: EMAIL,
      keyId: 'new-key-id',
      revoke: ['old-key-id'],
    });

    readest();
    field('signout').click();
    await vi.waitFor(() => expect(statusText()).toBe('Signed out.'));
    expect(relayCalls('DELETE').slice(1)).toEqual([
      ['DELETE', `${API}/keys/old-key-id`, {}, ''],
      ['DELETE', `${API}/keys/new-key-id`, {}, ''],
    ]);
    expect(files()[ACCOUNT_FILE]).toEqual({});
  });

  it('records a new key before handing it out, so a failed setup leaves it revocable', async () => {
    readest();
    settingsPostStatus = 500;
    await mount({ username: EMAIL, keyId: 'old-key-id' });
    await signIn('Sign-in failed: could not update KOReader Sync settings (HTTP 500)');
    expect(log.indexOf(`write ${ACCOUNT_FILE}`)).toBeLessThan(log.indexOf(`write ${TOKEN_FILE}`));
    expect(files()[ACCOUNT_FILE]).toEqual({ revoke: ['old-key-id', 'new-key-id'] });
    // Neither key is revoked yet: the reader may still be using either.
    expect(relayCalls('DELETE')).toEqual([]);
  });

  it('stores nothing when the code expires before it is approved', async () => {
    readest({ token: () => json(400, { error: 'expired_token' }) });
    await mount();
    await signIn('Sign-in failed: the code expired');
    expect(api.writeFile).not.toHaveBeenCalled();
    expect(settingsPosts).toEqual([]);
    expect(field('signin').disabled).toBe(false);
  });

  it('reports an unreachable Readest', async () => {
    api.relay.mockResolvedValue({ status: 502, body: 'relay failed', headers: [] });
    await mount();
    await signIn('Sign-in failed: Readest is unreachable (HTTP 502)');
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it('ignores a second click while a sign-in is running', async () => {
    readest({ token: () => PENDING });
    await mount();
    field('signin').click();
    field('signin').click();
    await vi.waitFor(() => expect(statusText()).toBe('Waiting for approval…'));
    expect(field('signin').disabled).toBe(true);
    expect(relayCalls('POST', '/code', SIGN_IN)).toHaveLength(1);
    field('signout').click(); // stop polling
  });

  it('stops waiting for approval when the user signs out', async () => {
    readest({ token: () => PENDING });
    await mount();
    field('signin').click();
    await vi.waitFor(() => expect(relayCalls('POST', '/token', SIGN_IN).length).toBeGreaterThan(0));

    field('signout').click();
    await vi.waitFor(() => expect(statusText()).toBe('Signed out.'));
    await vi.waitFor(() => expect(field('signin').disabled).toBe(false));
    const polls = relayCalls('POST', '/token', SIGN_IN).length;
    await new Promise((r) => setTimeout(r, 20));
    expect(relayCalls('POST', '/token', SIGN_IN)).toHaveLength(polls);
    expect(files()[TOKEN_FILE]).toEqual({});
  });

  it('revokes a key approved after the user signed out', async () => {
    let approve: (v: unknown) => void = () => {};
    // The approval lands while the poll is in flight.
    readest({ token: () => new Promise((r) => (approve = r)) });
    await mount();
    field('signin').click();
    await vi.waitFor(() => expect(relayCalls('POST', '/token', SIGN_IN)).toHaveLength(1));
    field('signout').click();
    approve(json(200, KEY));

    await vi.waitFor(() =>
      expect(relayCalls('DELETE')).toEqual([['DELETE', `${API}/keys/new-key-id`, {}, '']]),
    );
    expect(statusText()).toBe('Signed out.');
    expect(files()[TOKEN_FILE]).toEqual({});
  });

  it('signs out by revoking the key first, then clearing the card and Readest’s sync settings', async () => {
    readest();
    deviceSettings = { koServerUrl: API };
    await mount({ username: EMAIL, keyId: 'key-id' });
    expect(statusText()).toBe(`Signed in as ${EMAIL}.`);

    field('signout').click();
    await vi.waitFor(() => expect(statusText()).toBe('Signed out.'));
    expect(log).toEqual([
      'DELETE /keys/key-id',
      `write ${ACCOUNT_FILE}`,
      `write ${TOKEN_FILE}`,
      'settings',
    ]);
    expect(settingsPosts).toEqual([{ koServerUrl: '', koUsername: '', koPassword: '' }]);
    expect(files()).toEqual({ [ACCOUNT_FILE]: {}, [TOKEN_FILE]: {} });
  });

  it('leaves a KOReader Sync server the user set up later alone at sign-out', async () => {
    readest();
    deviceSettings = { koServerUrl: 'https://sync.koreader.rocks' };
    await mount({ username: EMAIL, keyId: 'key-id' });
    field('signout').click();
    await vi.waitFor(() => expect(statusText()).toBe('Signed out.'));
    expect(settingsPosts).toEqual([]);
  });

  // The buttons follow the card's state: Sign in, with the progress sync choice
  // it applies, while signed out; Sign out while signed in.
  describe('buttons', () => {
    const syncRow = () => container.querySelector('[data-kosync-row]');

    it('offers Sign in and the progress sync choice while signed out', async () => {
      readest();
      await mount();
      expect(shown(field('signin'))).toBe(true);
      expect(shown(syncRow())).toBe(true);
      expect(shown(field('signout'))).toBe(false);
    });

    it('offers only Sign out while signed in', async () => {
      readest();
      await mount({ username: EMAIL, keyId: 'key-id' });
      expect(shown(field('signin'))).toBe(false);
      expect(shown(syncRow())).toBe(false);
      expect(shown(field('signout'))).toBe(true);
    });

    it('switches as the user signs in and out', async () => {
      readest();
      await mount();
      await signIn();
      expect(shown(field('signin'))).toBe(false);
      expect(shown(field('signout'))).toBe(true);

      field('signout').click();
      await vi.waitFor(() => expect(statusText()).toBe('Signed out.'));
      expect(shown(field('signin'))).toBe(true);
      expect(shown(field('signout'))).toBe(false);
    });

    // The account file is cleared first, so the card is signed out (a reload
    // shows Sign in) even when clearing KOReader Sync afterwards fails.
    it('shows Sign in once the account is cleared, even if later cleanup fails', async () => {
      readest();
      deviceSettings = { koServerUrl: API };
      settingsPostStatus = 500;
      await mount({ username: EMAIL, keyId: 'key-id' });
      field('signout').click();
      await vi.waitFor(() => expect(statusText()).toMatch(/^Error: /));
      expect(files()[ACCOUNT_FILE]).toEqual({});
      expect(shown(field('signin'))).toBe(true);
      expect(shown(field('signout'))).toBe(false);
    });
  });

  describe('updates', () => {
    const latest = (version: string) =>
      api.relay.mockImplementation(async (method: string, url: string) => {
        log.push(`${method} ${url}`);
        return url === `${RELEASES}/latest.json` ? json(200, { version }) : json(404, {});
      });
    const updateText = () => container.querySelector('[data-update]')?.textContent ?? '';
    const checkForUpdate = async (result: string) => {
      field('check').click();
      await vi.waitFor(() => expect(updateText()).toBe(result));
      expect(field('check').disabled).toBe(false);
    };

    it('shows the installed version and installs a newer Readest release', async () => {
      latest('0.12.11');
      api.dir = '/plugins/readest';
      await mount();
      expect(container.querySelector('[data-version]')?.textContent).toBe('0.12.10');
      expect(shown(field('update'))).toBe(false);

      await checkForUpdate('A new version is available: v0.12.11 (current: v0.12.10).');
      expect(shown(field('update'))).toBe(true);

      log.length = 0;
      field('update').click();
      await vi.waitFor(() =>
        expect(updateText()).toBe('Updated to v0.12.11. Reload this page to use it.'),
      );
      expect(log).toEqual([
        `fetch ${RELEASES}/v0.12.11/Readest-0.12.11.crosspoint-plugin.zip -> /plugins/readest/update.zip`,
        'write /plugins/readest/plugin.js',
        'write /plugins/readest/device.json',
        'write /plugins/readest/README.md',
        // Last, so an update cut short still reports the old version.
        'write /plugins/readest/manifest.json',
        'delete /plugins/readest/update.zip',
      ]);
      expect(fakeJsZip.loadAsync).toHaveBeenCalledWith(ZIP_BYTES.buffer);
      const written = Object.fromEntries(
        api.writeFile.mock.calls.map(([path, b64]) => [path, atob(b64 as string)]),
      );
      expect(written['/plugins/readest/plugin.js']).toBe(RELEASE_ZIP['readest/plugin.js']);
      expect(container.querySelector('[data-version]')?.textContent).toBe('0.12.11');
      expect(shown(field('update'))).toBe(false);
    });

    // The release job stamps the real version; the committed one is a
    // placeholder older than any release, so a copy from the repo updates too.
    it('offers a copy from the repo the latest release', async () => {
      latest('0.12.11');
      installedVersion = JSON.parse(read('manifest.json')).version;
      await mount();
      await checkForUpdate(`A new version is available: v0.12.11 (current: v${installedVersion}).`);
      expect(shown(field('update'))).toBe(true);
    });

    it('compares versions by number', async () => {
      latest('0.12.9');
      await mount();
      await checkForUpdate('You are up to date (v0.12.10).');
      expect(shown(field('update'))).toBe(false);
    });

    it('says so when Readest can’t be reached', async () => {
      api.relay.mockResolvedValue(json(404, {}));
      await mount();
      await checkForUpdate('Failed to check for update. Please try again later.');
      expect(shown(field('update'))).toBe(false);
    });

    // Firmware older than api.dir loads a plugin from /.crosspoint/plugins
    // before the other roots, so an update written there is the one it runs.
    it('keeps the installed plugin when the download fails', async () => {
      latest('0.12.11');
      api.fetchToSd.mockResolvedValue({ error: 'http status', status: 404, bytes: 0 });
      await mount();
      await checkForUpdate('A new version is available: v0.12.11 (current: v0.12.10).');
      field('update').click();
      await vi.waitFor(() => expect(updateText()).toBe('Failed to install update: HTTP 404'));
      expect(api.fetchToSd).toHaveBeenCalledWith(
        `${RELEASES}/v0.12.11/Readest-0.12.11.crosspoint-plugin.zip`,
        '/.crosspoint/plugins/readest/update.zip',
        {},
      );
      expect(api.writeFile).not.toHaveBeenCalled();
      expect(shown(field('update'))).toBe(true);
    });
  });

  // CrossPoint saves dictionary lookups to /vocabulary.jsonl and sends no event
  // for them, so the card reads the file and sends new ones to Readest. It
  // can't read the reader's key, so this browser keeps a key of its own.
  describe('vocabulary', () => {
    const BROWSER_KEY = 'readest-key';
    // One line of /vocabulary.jsonl, as CrossPoint 2.1 writes it.
    const record = (id: string, word: string, title = 'Alice') => ({
      v: 1,
      id,
      timestamp: 1790000000,
      word,
      headword: word.toLowerCase(),
      definition: 'A definition from the reader’s dictionary.',
      definition_truncated: false,
      title,
      author: 'Lewis Carroll',
      series: '',
      series_index: null,
      chapter: 'Down the Rabbit-Hole',
      page: 3,
      spine: 2,
      start_offset: 120,
    });
    const lines = (...records: ReturnType<typeof record>[]) =>
      records.map((r) => `${JSON.stringify(r)}\n`).join('');
    // What reaches Readest: the word and its book, not the definition.
    const lookup = (word: string, title = 'Alice') => ({
      word,
      title,
      author: 'Lewis Carroll',
      timestamp: 1790000000,
    });
    const sent = () =>
      relayCalls('POST', '/vocabulary').map(([, , headers, body]) => ({
        auth: (headers as Record<string, string>)['Authorization'],
        lookups: JSON.parse(body as string).lookups,
      }));
    const vocabularyText = () => container.querySelector('[data-vocabulary]')?.textContent ?? '';
    const keepInBrowser = (id: string, access_token: string) =>
      localStorage.setItem(BROWSER_KEY, JSON.stringify({ id, access_token }));
    const signedIn = { username: EMAIL, keyId: 'reader-key-id', revoke: [] };
    // The last lookup sent, and the account it went to.
    const sentTo = (id: string, username = EMAIL) => ({ username, id });

    it('has this browser approve a code once, then sends the reader’s lookups', async () => {
      let approved = false;
      readest({ token: () => (approved ? json(200, KEY) : PENDING) });
      vocabularyFile = lines(record('a1', 'Curiouser'), record('a2', 'Jabberwock'));
      await mount(signedIn);
      // No key in this browser yet: opening the page only counts them.
      await vi.waitFor(() => expect(vocabularyText()).toBe('2 new lookups to send.'));
      expect(sent()).toEqual([]);

      field('vocabulary').click();
      await vi.waitFor(() => expect(vocabularyText()).toBe('Waiting for approval…'));
      expect(container.querySelector('[data-user-code]')?.textContent).toBe('BCDF-GHJK');
      expect((container.querySelector('[data-code]') as HTMLElement).hidden).toBe(false);

      approved = true;
      await vi.waitFor(() => expect(vocabularyText()).toBe('Sent 2 lookups to Readest.'));
      expect((container.querySelector('[data-code]') as HTMLElement).hidden).toBe(true);
      expect(sent()).toEqual([
        { auth: 'Bearer device-key', lookups: [lookup('Curiouser'), lookup('Jabberwock')] },
      ]);
      // Sign-in and sign-out revoke the browser's key with the reader's.
      expect(files()[ACCOUNT_FILE]).toEqual({
        ...signedIn,
        revoke: ['new-key-id'],
        vocabularySent: { username: EMAIL, id: 'a2' },
      });
      expect(JSON.parse(localStorage.getItem(BROWSER_KEY)!)).toEqual({
        id: 'new-key-id',
        access_token: 'device-key',
      });
      // The reader's own key file is untouched.
      expect(files()[TOKEN_FILE]).toBeUndefined();
    });

    it('sends the lookups saved since the last send whenever the page opens', async () => {
      readest();
      keepInBrowser('browser-key-id', 'browser-key');
      vocabularyFile = lines(
        record('a1', 'Curiouser'),
        record('a2', 'Jabberwock'),
        record('a3', 'Bandersnatch'),
      );
      await mount({ ...signedIn, revoke: ['browser-key-id'], vocabularySent: sentTo('a1') });
      await vi.waitFor(() => expect(vocabularyText()).toBe('Sent 2 lookups to Readest.'));
      expect(sent()).toEqual([
        { auth: 'Bearer browser-key', lookups: [lookup('Jabberwock'), lookup('Bandersnatch')] },
      ]);
      expect(relayCalls('POST', '/code', SIGN_IN)).toEqual([]);
      expect(files()[ACCOUNT_FILE]).toMatchObject({ vocabularySent: sentTo('a3') });

      field('vocabulary').click();
      await vi.waitFor(() => expect(vocabularyText()).toBe('No new lookups to send.'));
      expect(sent()).toHaveLength(1);
    });

    it('sends them all when the file no longer holds the last one sent', async () => {
      readest();
      keepInBrowser('browser-key-id', 'browser-key');
      vocabularyFile = lines(record('b1', 'Curiouser'));
      await mount({ ...signedIn, revoke: ['browser-key-id'], vocabularySent: sentTo('a3') });
      await vi.waitFor(() => expect(vocabularyText()).toBe('Sent 1 lookup to Readest.'));
      expect(sent()).toEqual([{ auth: 'Bearer browser-key', lookups: [lookup('Curiouser')] }]);
    });

    // A browser signed in to Readest as someone else may approve the code.
    it('refuses a code approved for another account than the reader’s', async () => {
      let approved = false;
      const other = { ...KEY, username: 'other@example.com' };
      readest({ token: () => (approved ? json(200, other) : PENDING) });
      vocabularyFile = lines(record('a1', 'Curiouser'));
      await mount(signedIn);
      field('vocabulary').click();
      await vi.waitFor(() => expect(vocabularyText()).toBe('Waiting for approval…'));
      approved = true;
      await vi.waitFor(() =>
        expect(vocabularyText()).toBe(
          `Failed to send lookups: the code was approved as other@example.com, but this reader is signed in as ${EMAIL}.`,
        ),
      );
      expect(sent()).toEqual([]);
      expect(relayCalls('DELETE')).toEqual([['DELETE', `${API}/keys/new-key-id`, {}, '']]);
      expect(localStorage.getItem(BROWSER_KEY)).toBeNull();
      expect(files()[ACCOUNT_FILE]).toBeUndefined();
    });

    it('remembers what it sent across signing out and in to the same account', async () => {
      readest();
      keepInBrowser('browser-key-id', 'browser-key');
      vocabularyFile = lines(record('a1', 'Curiouser'), record('a2', 'Jabberwock'));
      await mount({ ...signedIn, revoke: ['browser-key-id'], vocabularySent: sentTo('a1') });
      await vi.waitFor(() => expect(vocabularyText()).toBe('Sent 1 lookup to Readest.'));
      field('signout').click();
      await vi.waitFor(() => expect(statusText()).toBe('Signed out.'));
      expect(files()[ACCOUNT_FILE]).toEqual({ vocabularySent: sentTo('a2') });

      vocabularyFile += lines(record('a3', 'Bandersnatch'));
      await signIn();
      await vi.waitFor(() => expect(vocabularyText()).toBe('Sent 1 lookup to Readest.'));
      expect(sent().map(({ lookups }) => lookups)).toEqual([
        [lookup('Jabberwock')],
        [lookup('Bandersnatch')],
      ]);
      expect(files()[ACCOUNT_FILE]).toMatchObject({ vocabularySent: sentTo('a3') });
    });

    it('sends every lookup to another account', async () => {
      readest();
      vocabularyFile = lines(record('a1', 'Curiouser'), record('a2', 'Jabberwock'));
      await mount({ vocabularySent: sentTo('a2', 'other@example.com') });
      await signIn();
      await vi.waitFor(() => expect(vocabularyText()).toBe('Sent 2 lookups to Readest.'));
      expect(sent()).toEqual([
        { auth: 'Bearer device-key', lookups: [lookup('Curiouser'), lookup('Jabberwock')] },
      ]);
    });

    it('keeps the key it signed in with and sends right away', async () => {
      readest();
      vocabularyFile = lines(record('a1', 'Curiouser'));
      await mount();
      await signIn();
      await vi.waitFor(() => expect(vocabularyText()).toBe('Sent 1 lookup to Readest.'));
      expect(sent()).toEqual([{ auth: 'Bearer device-key', lookups: [lookup('Curiouser')] }]);
      expect(relayCalls('POST', '/code', SIGN_IN)).toHaveLength(1);
      expect(JSON.parse(localStorage.getItem(BROWSER_KEY)!)).toEqual({
        id: 'new-key-id',
        access_token: 'device-key',
      });
    });

    // Another reader may have had this address, or signed in again elsewhere.
    it('never sends with a key this reader’s account didn’t hand out', async () => {
      readest();
      keepInBrowser('other-key-id', 'other-key');
      vocabularyFile = lines(record('a1', 'Curiouser'));
      await mount(signedIn);
      await vi.waitFor(() => expect(vocabularyText()).toBe('1 new lookup to send.'));
      expect(sent()).toEqual([]);
    });

    it('forgets a key Readest refuses', async () => {
      readest({ vocabulary: () => json(401, { message: 'Unauthorized' }) });
      keepInBrowser('browser-key-id', 'browser-key');
      vocabularyFile = lines(record('a1', 'Curiouser'));
      await mount({ ...signedIn, revoke: ['browser-key-id'] });
      await vi.waitFor(() =>
        expect(vocabularyText()).toBe(
          'Failed to send lookups: Readest refused this browser’s key. Send again to approve a new one.',
        ),
      );
      expect(localStorage.getItem(BROWSER_KEY)).toBeNull();
      expect(files()[ACCOUNT_FILE]).toBeUndefined();
    });

    // The device's relay holds each request in its small memory.
    it('sends in small batches and records each one, so a failure resumes after it', async () => {
      readest({ vocabulary: (n) => (n < 1 ? json(200, { words: 1 }) : json(500, {})) });
      keepInBrowser('browser-key-id', 'browser-key');
      const title = 'A'.repeat(200);
      const records = Array.from({ length: 60 }, (_, i) => record(`r${i}`, `word${i}`, title));
      vocabularyFile = lines(...records);
      await mount({ ...signedIn, revoke: ['browser-key-id'] });
      await vi.waitFor(() => expect(vocabularyText()).toBe('Failed to send lookups: HTTP 500'));
      const calls = relayCalls('POST', '/vocabulary');
      expect(calls).toHaveLength(2);
      for (const [, , , body] of calls) {
        expect(new TextEncoder().encode(body as string).length).toBeLessThanOrEqual(4 * 1024);
      }
      const first = sent()[0]!.lookups as { word: string }[];
      expect(first.length).toBeGreaterThan(1);
      expect(first.length).toBeLessThan(60);
      expect(files()[ACCOUNT_FILE]).toMatchObject({
        vocabularySent: sentTo(`r${first.length - 1}`),
      });
    });

    it('says what to turn on when the reader has saved no lookups', async () => {
      readest();
      await mount(signedIn);
      // Opening the page says nothing; a click explains.
      expect(vocabularyText()).toBe('');
      field('vocabulary').click();
      await vi.waitFor(() =>
        expect(vocabularyText()).toBe(
          'The reader has saved no lookups. Turn on Save Vocabulary Lookups in its Reader settings.',
        ),
      );
      expect(relayCalls('POST', '/code', SIGN_IN)).toEqual([]);
    });

    it('revokes and forgets this browser’s key at sign-out', async () => {
      readest();
      keepInBrowser('browser-key-id', 'browser-key');
      await mount({ ...signedIn, revoke: ['browser-key-id'] });
      field('signout').click();
      await vi.waitFor(() => expect(statusText()).toBe('Signed out.'));
      expect(relayCalls('DELETE')).toEqual([
        ['DELETE', `${API}/keys/browser-key-id`, {}, ''],
        ['DELETE', `${API}/keys/reader-key-id`, {}, ''],
      ]);
      expect(localStorage.getItem(BROWSER_KEY)).toBeNull();
    });

    it('offers Send vocabulary only while signed in', async () => {
      readest();
      await mount();
      expect(shown(container.querySelector('[data-vocabulary-row]'))).toBe(false);
      await signIn();
      expect(shown(container.querySelector('[data-vocabulary-row]'))).toBe(true);
    });
  });

  it('leaves sign-in to the web page, the only one that can set up progress sync', () => {
    // The firmware refuses plugin writes to KOReader Sync settings, so a
    // sign-in on the reader's own screen left progress sync silently off.
    // Without an auth block, Plugins → Readest tells the user to sign in on
    // the web Settings page instead.
    expect(deviceJson).not.toHaveProperty('auth');
    // The reader reads the key where the web page writes it.
    expect(deviceJson.token).toEqual({ file: TOKEN_FILE, path: 'access_token' });
  });

  it('pages the catalog in steps of the page size the firmware displays', () => {
    // The firmware shows `page_size` rows and drops the lookahead row, so the
    // server must step pages by `page_size`, not by {limit} (page_size + 1).
    const vars = { page: '2', query: 'moby' };
    for (const template of [deviceJson.browse.url, deviceJson.browse.search.url]) {
      const url = new URL(fill(template, vars));
      expect(`${url.origin}${url.pathname}`).toBe(`${API}/books`);
      expect(url.searchParams.get('page')).toBe('2');
      expect(Number(url.searchParams.get('per_page'))).toBe(deviceJson.browse.page_size);
    }
    expect(deviceJson.browse.headers).toEqual({ Authorization: 'Bearer {token}' });
    expect(deviceJson.download.url_path).toBe('downloadUrl');
  });

  it('keeps the key where the device web server will not serve it', () => {
    // GET /download refuses any path whose file name starts with a dot.
    expect(TOKEN_FILE.split('/').pop()).toMatch(/^\./);
  });

  it('reports each reading session to Readest', () => {
    const handler = deviceJson.events['reader.session'];
    expect(handler.connect).toBe(true);
    expect(handler.request.url).toBe(`${API}/sessions`);
    expect(fill(handler.request.headers.Authorization, { token: 'device-key' })).toBe(
      'Bearer device-key',
    );
    const body = fill(handler.request.body, {
      'event.document': '0123456789abcdef0123456789abcdef',
      'event.start_time': '1790000000',
      'event.duration_seconds': '600',
      'event.start_progress_bp': '5100',
      'event.end_progress_bp': '5230',
    });
    expect(JSON.parse(body)).toEqual({
      document: '0123456789abcdef0123456789abcdef',
      start_time: 1790000000,
      duration: 600,
      start_bp: 5100,
      end_bp: 5230,
    });
  });
});
