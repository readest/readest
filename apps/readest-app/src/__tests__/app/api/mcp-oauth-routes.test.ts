// @vitest-environment node
import { createHash, randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  user: null as { id: string } | null,
  tables: {} as Record<string, Record<string, unknown>[]>,
  beforeToken: () => {},
}));

vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => (h.user ? { user: h.user, token: 't' } : {}),
}));
vi.mock('@/libs/syncThrottle', () => ({ throttleSync: async () => null }));

// The tables of migration 043 in memory, with the few filters the routes use,
// and its defaults and cascades.
vi.mock('@/utils/supabase', () => ({
  createSupabaseAdminClient: () => ({
    from: (table: string) => {
      const rows = () => (h.tables[table] ??= []);
      const filters: ((row: Row) => boolean)[] = [];
      const matched = () => rows().filter((row) => filters.every((f) => f(row)));
      let run = () => matched();
      let single = false;
      let error: { code: string } | null = null;
      const where = (f: (row: Row) => boolean) => {
        filters.push(f);
        return builder;
      };
      const builder: Record<string, unknown> = {
        select: () => builder,
        order: () => builder,
        eq: (k: string, v: unknown) => where((r) => r[k] === v),
        is: (k: string, v: unknown) => where((r) => (r[k] ?? null) === v),
        not: (k: string, _op: string, v: unknown) => where((r) => (r[k] ?? null) !== v),
        gt: (k: string, v: string) => where((r) => String(r[k]) > v),
        lt: (k: string, v: string) => where((r) => String(r[k]) < v),
        or: (list: string) =>
          where((r) =>
            list.split(',').some((part) => {
              const [k, , v] = part.split('.');
              return r[k!] === v;
            }),
          ),
        insert: (row: Row) => {
          run = () => {
            const now = new Date().toISOString();
            if (table === 'mcp_access_tokens') {
              h.beforeToken();
              if (!h.tables['mcp_grants']?.some((g) => g['id'] === row['grant_id'])) {
                error = { code: '23503' };
                return [];
              }
            }
            rows().push({ id: randomUUID(), created_at: now, ...row });
            return [];
          };
          return builder;
        },
        update: (patch: Row) => {
          run = () => matched().map((row) => Object.assign(row, patch));
          return builder;
        },
        delete: () => {
          run = () => {
            const gone = matched();
            h.tables[table] = rows().filter((row) => !gone.includes(row));
            if (table === 'mcp_grants') {
              const ids = gone.map((row) => row['id']);
              h.tables['mcp_access_tokens'] = (h.tables['mcp_access_tokens'] ?? []).filter(
                (token) => !ids.includes(token['grant_id']),
              );
            }
            return gone;
          };
          return builder;
        },
        maybeSingle: () => {
          single = true;
          return builder;
        },
        // biome-ignore lint/suspicious/noThenProperty: mock PostgREST builder is intentionally thenable
        then: (resolve: (v: unknown) => unknown) => {
          const data = run().map((row) => ({
            ...row,
            mcp_grants: h.tables['mcp_grants']?.find((g) => g['id'] === row['grant_id']),
            mcp_clients: h.tables['mcp_clients']?.find((c) => c['id'] === row['client_id']),
          }));
          return resolve({ data: single ? (data[0] ?? null) : data, error });
        },
      };
      return builder;
    },
  }),
}));

import { GET as getServer } from '@/app/.well-known/oauth-authorization-server/route';
import { GET as getResource } from '@/app/.well-known/oauth-protected-resource/api/mcp/route';
import { DELETE as disconnect } from '@/app/api/mcp/apps/[id]/route';
import { GET as listApps } from '@/app/api/mcp/apps/route';
import { GET as describeRequest, POST as approve } from '@/app/api/mcp/authorize/route';
import { POST as register } from '@/app/api/mcp/register/route';
import { POST as revoke } from '@/app/api/mcp/revoke/route';
import { POST as callMCP } from '@/app/api/mcp/route';
import { POST as requestToken } from '@/app/api/mcp/token/route';
import { sha256Hex } from '@/libs/crosspoint';

const ORIGIN = 'https://web.readest.com';
const USER = { id: '11111111-2222-4333-8444-555555555555' };
const OTHER = { id: '99999999-2222-4333-8444-555555555555' };
const CALLBACK = 'https://ai.example.com/callback';
const GOOGLE = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-1-readest';
const VERIFIER = 'v'.repeat(64);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const post = (path: string, init: RequestInit) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', ...init });

const registerApp = (metadata: Row = {}) =>
  register(
    post('/api/mcp/register', {
      body: JSON.stringify({
        client_name: 'Example AI',
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: 'none',
        ...metadata,
      }),
    }),
  );
const newApp = async (metadata?: Row) => (await registerApp(metadata)).json();

const query = (clientId: string, params: Record<string, string> = {}) =>
  new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${ORIGIN}/api/mcp`,
    ...params,
  });
const describe_ = (params: URLSearchParams) =>
  describeRequest(new Request(`${ORIGIN}/api/mcp/authorize?${params}`));
const approveApp = (params: URLSearchParams) => approve(post(`/api/mcp/authorize?${params}`, {}));
const redirectOf = async (res: Response) => new URL((await res.json()).redirect);

const token = (params: Record<string, string>, headers: Record<string, string> = {}) =>
  requestToken(post('/api/mcp/token', { body: new URLSearchParams(params), headers }));
const refresh = (clientId: string, refreshToken: string) =>
  token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });

const getCode = async (clientId: string, redirectUri = CALLBACK) =>
  (
    await redirectOf(await approveApp(query(clientId, { redirect_uri: redirectUri })))
  ).searchParams.get('code')!;
const trade = (clientId: string, code: string, params: Record<string, string> = {}) =>
  token({
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    code_verifier: VERIFIER,
    ...params,
  });

/** An app the user connected, with its first tokens. */
const connect = async (metadata?: Row) => {
  const app = await newApp(metadata);
  const code = await getCode(app.client_id, app.redirect_uris[0]);
  const secret: Record<string, string> = app.client_secret
    ? { client_secret: app.client_secret }
    : {};
  const tokens = await (await trade(app.client_id, code, secret)).json();
  return { app, code, tokens };
};

const call = (accessToken: string) =>
  callMCP(
    post('/api/mcp', {
      headers: { authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
  );

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-02T00:00:00Z'), toFake: ['Date'] });
  h.user = USER;
  h.tables = {};
  h.beforeToken = () => {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('finding the sign-in', () => {
  it('an app without a key is told where to sign in', async () => {
    const res = await callMCP(post('/api/mcp', { body: '{}' }));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp", scope="library:read"`,
    );
  });

  it('the resource names the server, and the server its endpoints', async () => {
    const resource = await getResource(
      new Request(`${ORIGIN}/.well-known/oauth-protected-resource/api/mcp`),
    ).json();
    expect(resource).toMatchObject({
      resource: `${ORIGIN}/api/mcp`,
      authorization_servers: [ORIGIN],
      scopes_supported: ['library:read'],
    });
    const server = await getServer(
      new Request(`${ORIGIN}/.well-known/oauth-authorization-server`),
    ).json();
    expect(server).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/api/mcp/token`,
      registration_endpoint: `${ORIGIN}/api/mcp/register`,
      revocation_endpoint: `${ORIGIN}/api/mcp/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    });
  });
});

describe('a self-hosted server behind a proxy', () => {
  // There a request names the address the server listens on.
  it('goes by the address it is configured with', async () => {
    vi.stubEnv('API_BASE_URL', 'https://books.example.com/');
    const inside = (path: string, init?: RequestInit) =>
      new Request(`http://0.0.0.0:3000${path}`, init);
    const server = await getServer(inside('/.well-known/oauth-authorization-server')).json();
    expect(server.issuer).toBe('https://books.example.com');
    expect(server.token_endpoint).toBe('https://books.example.com/api/mcp/token');
    const resource = 'https://books.example.com/api/mcp';
    const path = '/.well-known/oauth-protected-resource/api/mcp';
    expect((await getResource(inside(path)).json()).resource).toBe(resource);
    const refused = await callMCP(inside('/api/mcp', { method: 'POST', body: '{}' }));
    expect(refused.headers.get('www-authenticate')).toContain(`https://books.example.com${path}`);

    const { client_id } = await newApp();
    const redirect = await redirectOf(
      await approve(
        inside(`/api/mcp/authorize?${query(client_id, { resource })}`, { method: 'POST' }),
      ),
    );
    expect(redirect.searchParams.get('iss')).toBe('https://books.example.com');
    expect(redirect.searchParams.has('code')).toBe(true);
  });
});

describe('registering an app', () => {
  it('gives a public app an id and no secret', async () => {
    const res = await registerApp();
    expect(res.status).toBe(201);
    const app = await res.json();
    expect(app).toMatchObject({
      client_id: expect.any(String),
      client_name: 'Example AI',
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
    });
    expect(app).not.toHaveProperty('client_secret');
  });

  it('gives an app that names no method a secret, and keeps only its hash', async () => {
    const app = await newApp({ token_endpoint_auth_method: undefined });
    expect(app).toMatchObject({
      token_endpoint_auth_method: 'client_secret_basic',
      client_secret_expires_at: 0,
    });
    expect(h.tables['mcp_clients']![0]!['secret_hash']).toBe(await sha256Hex(app.client_secret));
    expect(JSON.stringify(h.tables)).not.toContain(app.client_secret);
  });

  it.each([
    'http://ai.example.com/callback',
    'javascript:alert(1)//https://ai.example.com',
    'cursor://callback',
    'https://ai.example.com/callback#x',
    'not a url',
  ])('refuses to send users to %s', async (uri) => {
    const res = await registerApp({ redirect_uris: [CALLBACK, uri] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_redirect_uri');
    expect(h.tables['mcp_clients'] ?? []).toEqual([]);
  });

  it('refuses a body that is not client metadata', async () => {
    const res = await register(post('/api/mcp/register', { body: 'nope' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_client_metadata');
  });

  it('clears apps nobody connected, and keeps the others', async () => {
    const unused = await newApp();
    const { app } = await connect();
    vi.setSystemTime(Date.now() + 8 * DAY);
    await newApp();
    const ids = h.tables['mcp_clients']!.map((row) => row['id']);
    expect(ids).not.toContain(unused.client_id);
    expect(ids).toContain(app.client_id);
  });
});

describe('asking the user', () => {
  it('describes the app and where it goes, without signing anyone in', async () => {
    h.user = null;
    const { client_id } = await newApp();
    const res = await describe_(query(client_id));
    expect(res.status).toBe(200);
    const info = await res.json();
    expect(info).toMatchObject({
      name: 'Example AI',
      host: 'ai.example.com',
      path: '/callback',
      local: false,
      problem: null,
    });
    const cancel = new URL(info.cancel);
    expect(Object.fromEntries(cancel.searchParams)).toEqual({
      error: 'access_denied',
      state: 'xyz',
      iss: ORIGIN,
    });
  });

  it('gives the whole address on a host where anyone can put a page', async () => {
    const uri = 'https://me:claude.ai@storage.example.com/someones-bucket/cb.html?to=x';
    const { client_id } = await newApp({ redirect_uris: [uri] });
    const info = await (await describe_(query(client_id, { redirect_uri: uri }))).json();
    expect(info).toMatchObject({
      host: 'storage.example.com',
      path: '/someones-bucket/cb.html?to=x',
    });
  });

  it('never sends the user to an address the app did not register', async () => {
    const { client_id } = await newApp();
    for (const params of [
      query(client_id, { redirect_uri: 'https://evil.example.com/callback' }),
      query(client_id, { redirect_uri: `${CALLBACK}/other` }),
      query('unknown'),
    ]) {
      for (const res of [await describe_(params), await approveApp(params)]) {
        expect(res.status).toBe(400);
        expect(JSON.stringify(await res.json())).not.toContain('://');
      }
    }
    expect(h.tables['mcp_grants'] ?? []).toEqual([]);
  });

  it('lets an app on this computer listen on any port', async () => {
    const { client_id } = await newApp({ redirect_uris: ['http://localhost:3118/callback'] });
    const at = (redirect_uri: string) => describe_(query(client_id, { redirect_uri }));
    const res = await at('http://localhost:50123/callback');
    expect(await res.json()).toMatchObject({ host: 'localhost:50123', local: true });
    expect((await at('http://localhost:50123/other')).status).toBe(400);
    expect((await at('http://127.0.0.1:3118/callback')).status).toBe(400);
  });

  it.each([
    ['unsupported_response_type', { response_type: 'token' }],
    ['invalid_request', { code_challenge: '' }],
    ['invalid_request', { code_challenge_method: 'plain' }],
    // A token meant for another server would be handed to that server.
    ['invalid_target', { resource: 'https://evil.example.com/mcp' }],
  ])('has the app told %s for %o, but not before the user goes back to it', async (error, params) => {
    const { client_id } = await newApp();
    const info = await (await describe_(query(client_id, params))).json();
    // The page follows a `redirect` by itself, and anyone can register an address.
    expect(info).not.toHaveProperty('redirect');
    expect(info).toMatchObject({ problem: error, host: 'ai.example.com' });
    for (const redirect of [
      new URL(info.cancel),
      await redirectOf(await approveApp(query(client_id, params))),
    ]) {
      expect(redirect.origin + redirect.pathname).toBe(CALLBACK);
      expect(redirect.searchParams.get('error')).toBe(error);
    }
    expect(h.tables['mcp_grants'] ?? []).toEqual([]);
  });

  it('only a signed-in user can approve', async () => {
    const { client_id } = await newApp();
    h.user = null;
    expect((await approveApp(query(client_id))).status).toBe(401);
    expect(h.tables['mcp_grants'] ?? []).toEqual([]);
  });

  it('sends the app a code, and stores only its hash', async () => {
    const { client_id } = await newApp();
    const redirect = await redirectOf(await approveApp(query(client_id)));
    expect(redirect.searchParams.get('state')).toBe('xyz');
    expect(redirect.searchParams.get('iss')).toBe(ORIGIN);
    const code = redirect.searchParams.get('code')!;
    expect(h.tables['mcp_grants']![0]).toMatchObject({
      user_id: USER.id,
      code_hash: await sha256Hex(code),
    });
  });
});

describe('trading the code', () => {
  it('gives tokens that open the MCP server as the user', async () => {
    const { tokens } = await connect();
    expect(tokens).toEqual({
      access_token: expect.any(String),
      refresh_token: expect.any(String),
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'library:read',
    });
    expect((await call(tokens.access_token)).status).toBe(200);
    // Neither the refresh token nor a made-up token opens it.
    expect((await call(tokens.refresh_token)).status).toBe(401);
    expect((await call(`${tokens.access_token}0`)).status).toBe(401);
    for (const secret of [tokens.access_token, tokens.refresh_token]) {
      expect(JSON.stringify(h.tables)).not.toContain(secret);
    }
  });

  it('is never cached', async () => {
    const { client_id } = await newApp();
    const res = await trade(client_id, await getCode(client_id));
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('needs the verifier, the app and the address the code was made for', async () => {
    const { client_id } = await newApp();
    const other = await newApp();
    const code = await getCode(client_id);
    for (const res of [
      await trade(client_id, code, { code_verifier: 'w'.repeat(64) }),
      await trade(client_id, code, { code_verifier: '' }),
      await trade(other.client_id, code),
      await trade(client_id, code, { redirect_uri: 'https://ai.example.com/other' }),
      await trade(client_id, 'made-up'),
    ]) {
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('invalid_grant');
    }
    // None of those used the code up.
    expect((await trade(client_id, code, { redirect_uri: CALLBACK })).status).toBe(200);
  });

  it('refuses an old code', async () => {
    const { client_id } = await newApp();
    const code = await getCode(client_id);
    vi.setSystemTime(Date.now() + 11 * MINUTE);
    expect((await (await trade(client_id, code)).json()).error).toBe('invalid_grant');
  });

  it('a code used twice ends the connection it made', async () => {
    const { app, code, tokens } = await connect();
    expect((await (await trade(app.client_id, code)).json()).error).toBe('invalid_grant');
    expect((await call(tokens.access_token)).status).toBe(401);
  });

  it('needs the secret of an app that has one, in the body or the header', async () => {
    const app = await newApp({ token_endpoint_auth_method: 'client_secret_post' });
    const code = await getCode(app.client_id);
    for (const params of [{}, { client_secret: 'wrong' }]) {
      const res = await trade(app.client_id, code, params as Record<string, string>);
      expect(res.status).toBe(401);
      expect((await res.json()).error).toBe('invalid_client');
    }
    const basic = btoa(`${app.client_id}:${app.client_secret}`);
    const res = await token(
      { grant_type: 'authorization_code', code, code_verifier: VERIFIER },
      { authorization: `Basic ${basic}` },
    );
    expect(res.status).toBe(200);
  });

  it('names the grants it does not know', async () => {
    const { client_id } = await newApp();
    const res = await token({ grant_type: 'password', client_id });
    expect((await res.json()).error).toBe('unsupported_grant_type');
  });
});

describe('refreshing', () => {
  it('an access token ends after an hour, and a refresh gives a new one', async () => {
    const { app, tokens } = await connect();
    vi.setSystemTime(Date.now() + 61 * MINUTE);
    expect((await call(tokens.access_token)).status).toBe(401);
    const next = await (await refresh(app.client_id, tokens.refresh_token)).json();
    expect((await call(next.access_token)).status).toBe(200);
  });

  it('replaces the refresh token of a public app', async () => {
    const { app, tokens } = await connect();
    vi.setSystemTime(Date.now() + 61 * MINUTE);
    const next = await (await refresh(app.client_id, tokens.refresh_token)).json();
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    // The answer can get lost on the way: asking again at once still works.
    expect((await refresh(app.client_id, tokens.refresh_token)).status).toBe(200);
  });

  it('refreshing twice gives the same new token, so it does not matter which answer the app keeps', async () => {
    const { app, tokens } = await connect();
    const answers = await Promise.all([
      refresh(app.client_id, tokens.refresh_token),
      refresh(app.client_id, tokens.refresh_token),
    ]);
    answers.push(await refresh(app.client_id, tokens.refresh_token));
    const next = await Promise.all(answers.map((res) => res.json()));
    expect(new Set(next.map((answer) => answer.refresh_token)).size).toBe(1);
    expect((await refresh(app.client_id, next[0].refresh_token)).status).toBe(200);
  });

  it('using a replaced token does not make it last longer', async () => {
    const { app, tokens } = await connect();
    await refresh(app.client_id, tokens.refresh_token);
    vi.setSystemTime(Date.now() + 0.7 * MINUTE);
    expect((await refresh(app.client_id, tokens.refresh_token)).status).toBe(200);
    vi.setSystemTime(Date.now() + 0.7 * MINUTE);
    expect((await refresh(app.client_id, tokens.refresh_token)).status).toBe(400);
  });

  it('a replaced token used later ends the connection: one of the two holders stole it', async () => {
    const { app, tokens } = await connect();
    const next = await (await refresh(app.client_id, tokens.refresh_token)).json();
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    const reused = await refresh(app.client_id, tokens.refresh_token);
    expect((await reused.json()).error).toBe('invalid_grant');
    expect((await call(next.access_token)).status).toBe(401);
    expect((await refresh(app.client_id, next.refresh_token)).status).toBe(400);
  });

  it.each([2, 3])('ends it too when the thief refreshed %i times before', async (times) => {
    const { app, tokens } = await connect();
    let stolen = tokens;
    for (let i = 0; i < times; i++) {
      stolen = await (await refresh(app.client_id, stolen.refresh_token)).json();
    }
    expect((await refresh(app.client_id, tokens.refresh_token)).status).toBe(400);
    expect((await call(stolen.access_token)).status).toBe(401);
    expect((await refresh(app.client_id, stolen.refresh_token)).status).toBe(400);
  });

  it('a token of another app or of no known form ends nothing', async () => {
    const { app, tokens } = await connect();
    const other = await newApp();
    expect((await refresh(other.client_id, `${tokens.refresh_token}0`)).status).toBe(400);
    for (const made of ['', 'readest_rt_', 'readest_rt_nope_1', `readest_rt_${randomUUID()}_1`]) {
      expect((await refresh(app.client_id, made)).status).toBe(400);
    }
    expect((await call(tokens.access_token)).status).toBe(200);
  });

  // Google unlinks the account when a replaced token gets lost:
  // https://developers.google.com/identity/account-linking#persistent_linking
  it.each([
    ['Gemini', { redirect_uris: [GOOGLE] }],
    ['an app with a secret', { token_endpoint_auth_method: 'client_secret_post' }],
  ])('keeps the refresh token of %s', async (_name, metadata) => {
    const { app, tokens } = await connect(metadata);
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 100 * DAY);
      const res = await token({
        grant_type: 'refresh_token',
        client_id: app.client_id,
        refresh_token: tokens.refresh_token,
        ...(app.client_secret ? { client_secret: app.client_secret } : {}),
      });
      const next = await res.json();
      expect(next.refresh_token).toBe(tokens.refresh_token);
      expect((await call(next.access_token)).status).toBe(200);
    }
  });

  it('a refresh leaves the other access tokens alone, so two servers can share a connection', async () => {
    const { app, tokens } = await connect({ redirect_uris: [GOOGLE] });
    await refresh(app.client_id, tokens.refresh_token);
    expect((await call(tokens.access_token)).status).toBe(200);
  });

  it('an app not used for half a year has to ask again', async () => {
    const { app, tokens } = await connect();
    vi.setSystemTime(Date.now() + 181 * DAY);
    const res = await refresh(app.client_id, tokens.refresh_token);
    expect((await res.json()).error).toBe('invalid_grant');
  });

  it('a connection that ends during a refresh gives no token', async () => {
    const { app, tokens } = await connect();
    h.beforeToken = () => {
      h.tables['mcp_grants'] = [];
    };
    const res = await refresh(app.client_id, tokens.refresh_token);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_grant');
  });

  it('is for the app the token was given to', async () => {
    const { tokens } = await connect();
    const other = await newApp();
    expect((await refresh(other.client_id, tokens.refresh_token)).status).toBe(400);
  });
});

describe('disconnecting', () => {
  const list = async () => (await listApps(new Request(`${ORIGIN}/api/mcp/apps`))).json();
  const remove = (id: string) =>
    disconnect(new Request(`${ORIGIN}/api/mcp/apps/${id}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id }),
    });

  it('lists the apps the user connected, not the ones still signing in', async () => {
    await connect();
    await getCode((await newApp({ client_name: 'Never finished' })).client_id);
    expect(await list()).toEqual({
      apps: [
        {
          id: expect.any(String),
          name: 'Example AI',
          host: 'ai.example.com',
          created_at: '2027-01-02T00:00:00.000Z',
        },
      ],
    });
    h.user = OTHER;
    expect(await list()).toEqual({ apps: [] });
  });

  it('cuts an app off at once', async () => {
    const { app, tokens } = await connect();
    const { id } = (await list()).apps[0];
    expect((await remove(id)).status).toBe(200);
    expect((await call(tokens.access_token)).status).toBe(401);
    expect((await refresh(app.client_id, tokens.refresh_token)).status).toBe(400);
  });

  it('leaves the apps of other accounts alone', async () => {
    const { tokens } = await connect();
    const { id } = (await list()).apps[0];
    h.user = OTHER;
    await remove(id);
    expect((await call(tokens.access_token)).status).toBe(200);
  });

  it('is only for a signed-in user', async () => {
    h.user = null;
    expect((await listApps(new Request(`${ORIGIN}/api/mcp/apps`))).status).toBe(401);
    expect((await remove(randomUUID())).status).toBe(401);
  });

  it.each(['access_token', 'refresh_token'])('an app can end it with its %s', async (kind) => {
    const { app, tokens } = await connect();
    const other = await newApp();
    const end = (clientId: string) =>
      revoke(
        post('/api/mcp/revoke', {
          body: new URLSearchParams({ client_id: clientId, token: tokens[kind] }),
        }),
      );
    // Another app gets the same answer, and nothing happens.
    expect((await end(other.client_id)).status).toBe(200);
    expect((await call(tokens.access_token)).status).toBe(200);
    expect((await end(app.client_id)).status).toBe(200);
    expect((await call(tokens.access_token)).status).toBe(401);
    expect(await list()).toEqual({ apps: [] });
  });

  it('an app that lost its newest refresh token can end it with the one before', async () => {
    const { app, tokens } = await connect();
    await refresh(app.client_id, tokens.refresh_token);
    const body = new URLSearchParams({ client_id: app.client_id, token: tokens.refresh_token });
    await revoke(post('/api/mcp/revoke', { body }));
    expect(await list()).toEqual({ apps: [] });
  });
});
