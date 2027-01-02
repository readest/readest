// @vitest-environment node
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  validateUserAndToken: vi.fn(),
  throttleSync: vi.fn(),
  rpc: vi.fn(),
  calls: [] as unknown[][],
  keyRows: {} as Record<string, { data: unknown; error: unknown }>,
}));

vi.mock('@/utils/access', () => ({ validateUserAndToken: h.validateUserAndToken }));
vi.mock('@/libs/syncThrottle', () => ({ throttleSync: h.throttleSync }));

// Records [table, method, ...args]. Awaiting a query yields keyRows[op], where
// op is the write it performs, or select.
vi.mock('@/utils/supabase', () => ({
  createSupabaseAdminClient: () => ({
    rpc: h.rpc,
    from: (table: string) => {
      let op = 'select';
      const builder: Record<string, unknown> = {};
      for (const m of ['select', 'upsert', 'delete', 'eq', 'maybeSingle']) {
        builder[m] = (...args: unknown[]) => {
          if (m === 'upsert' || m === 'delete') op = m;
          h.calls.push([table, m, ...args]);
          return builder;
        };
      }
      builder['then'] = (resolve: (v: unknown) => unknown) =>
        resolve(h.keyRows[op] ?? { data: null, error: null });
      return builder;
    },
  }),
}));

import { POST } from '@/app/api/mcp/route';
import { DELETE as keyDELETE, GET as keyGET, POST as keyPOST } from '@/app/api/mcp/key/route';

const URL_ = 'https://web.readest.com/api/mcp';
const USER = '11111111-2222-4333-8444-555555555555';
const KEY = `readest_${'a'.repeat(64)}`;
const BOOK = '32bb20d7452627491831bb64a8d0dd94';
const MODERN = '2026-07-28';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const send = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request(URL_, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${KEY}`,
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );

const legacy = (method: string, params?: unknown) =>
  send({ jsonrpc: '2.0', id: 1, method, params }, { 'mcp-protocol-version': '2025-11-25' });

const meta = (version = MODERN) => ({
  'io.modelcontextprotocol/protocolVersion': version,
  'io.modelcontextprotocol/clientCapabilities': {},
});
const modern = (
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) =>
  send(
    { jsonrpc: '2.0', id: 'a', method, params: { ...params, _meta: meta() } },
    {
      'mcp-protocol-version': MODERN,
      'mcp-method': method,
      ...(typeof params['name'] === 'string' ? { 'mcp-name': params['name'] } : {}),
      ...headers,
    },
  );

const callTool = async (name: string, args: unknown = {}) => {
  const { result } = await (await legacy('tools/call', { name, arguments: args })).json();
  const text = result.content[0].text as string;
  return { isError: result.isError as boolean, text, json: () => JSON.parse(text) };
};

const bookRow = {
  book_hash: BOOK,
  title: 'The Three-Body Problem',
  author: 'Liu Cixin',
  format: 'EPUB',
  group_name: 'Sci-Fi',
  progress: [45, 180],
  created_at: '2026-10-01T00:00:00+00:00',
  updated_at: '2026-10-02T00:00:00+00:00',
  status: 'abandoned',
  highlights: 3,
  notes: 1,
  bookmarks: 2,
  metadata: null,
  notebook: null,
};

const highlightRow = {
  id: 'n1',
  book_hash: BOOK,
  title: 'The Three-Body Problem',
  author: 'Liu Cixin',
  text: 'Give civilization to the years.',
  note: 'Compare with Pascal',
  color: 'yellow',
  page: 12,
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
  created_at: '2026-10-02T00:00:00+00:00',
};

beforeEach(() => {
  h.calls.length = 0;
  h.keyRows = { select: { data: { user_id: USER }, error: null } };
  h.validateUserAndToken.mockReset().mockResolvedValue({});
  h.throttleSync.mockReset().mockResolvedValue(null);
  h.rpc.mockReset().mockResolvedValue({ data: { total: 0, items: [] }, error: null });
});

describe('MCP key check', () => {
  it('looks the key up by its hash', async () => {
    expect((await legacy('tools/list')).status).toBe(200);
    expect(h.calls).toContainEqual(['mcp_keys', 'eq', 'key_hash', sha256(KEY)]);
  });

  it('refuses an unknown key, and a request without one', async () => {
    h.keyRows['select'] = { data: null, error: null };
    const unknown = await legacy('tools/list');
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get('www-authenticate')).toMatch(/^Bearer /);
    expect((await send({}, { authorization: '' })).status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('does not call an outage a wrong key', async () => {
    h.keyRows['select'] = { data: null, error: { message: 'boom' } };
    expect((await legacy('tools/list')).status).toBe(500);
  });

  it('answers 429 for a throttled account', async () => {
    h.throttleSync.mockResolvedValue(Response.json({}, { status: 429 }));
    expect((await legacy('tools/list')).status).toBe(429);
    expect(h.throttleSync).toHaveBeenCalledWith(USER, 'mcp');
  });
});

describe('clients with the initialize handshake', () => {
  const initialize = async (protocolVersion: string) =>
    (
      await (
        await send({
          jsonrpc: '2.0',
          id: 0,
          method: 'initialize',
          params: { protocolVersion, capabilities: {}, clientInfo: { name: 'c', version: '1' } },
        })
      ).json()
    ).result;

  it('agrees on the version the client asks for, else offers its own', async () => {
    expect(await initialize('2025-06-18')).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'readest' },
      instructions: expect.stringContaining('Readest'),
    });
    expect((await initialize('2024-11-05')).protocolVersion).toBe('2025-11-25');
  });

  it('accepts notifications without a body', async () => {
    const res = await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
  });

  it('answers ping with an empty result', async () => {
    expect(await (await legacy('ping')).json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
  });

  it('answers an unknown method with a JSON-RPC error', async () => {
    const res = await legacy('resources/list');
    expect(res.status).toBe(200);
    expect((await res.json()).error.code).toBe(-32601);
  });
});

describe('clients of the 2026-07-28 protocol', () => {
  it('describes itself through server/discover', async () => {
    expect((await (await modern('server/discover')).json()).result).toMatchObject({
      resultType: 'complete',
      supportedVersions: [MODERN, '2025-11-25', '2025-06-18'],
      capabilities: { tools: {} },
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'readest' } },
      ttlMs: expect.any(Number),
      cacheScope: 'public',
    });
  });

  it('lists and calls tools without a handshake', async () => {
    expect((await (await modern('tools/list')).json()).result).toMatchObject({
      resultType: 'complete',
      ttlMs: expect.any(Number),
      cacheScope: 'public',
    });
    const res = await modern('tools/call', { name: 'list_books', arguments: {} });
    expect((await res.json()).result).toMatchObject({ resultType: 'complete', isError: false });
  });

  it('names its versions when it does not support the one asked for', async () => {
    const res = await send(
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta('2099-01-01') } },
      { 'mcp-protocol-version': '2099-01-01' },
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatchObject({
      code: -32022,
      data: { supported: [MODERN, '2025-11-25', '2025-06-18'], requested: '2099-01-01' },
    });
  });

  it.each([
    ['mcp-protocol-version', '2025-11-25'],
    ['mcp-method', 'tools/list'],
    ['mcp-name', 'get_book'],
  ])('refuses a %s header that differs from the body', async (header, value) => {
    const res = await modern('tools/call', { name: 'list_books' }, { [header]: value });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(-32020);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('refuses a request without its _meta', async () => {
    const res = await send(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/list' },
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(-32602);
  });

  it('answers an unknown method with 404', async () => {
    const res = await modern('initialize');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe(-32601);
  });
});

describe('malformed messages', () => {
  it.each([
    ['not JSON', '{', -32700],
    ['a batch', [{ jsonrpc: '2.0', id: 1, method: 'ping' }], -32600],
    ['no method', { jsonrpc: '2.0', id: 1 }, -32600],
  ])('refuses %s', async (_name, body, code) => {
    const res = await send(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(code);
  });
});

describe('tools', () => {
  it('are all marked read-only, with a schema for their input', async () => {
    const { tools } = (await (await legacy('tools/list')).json()).result;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
      'list_books',
      'get_book',
      'list_highlights',
    ]);
    for (const tool of tools) {
      expect(tool.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.description).toBeTruthy();
    }
    // Defaults are optional for the caller.
    expect(tools[0].inputSchema.required ?? []).toEqual([]);
    expect(tools[1].inputSchema.required).toEqual(['book_id']);
  });

  it('list_books reads only the account of the key', async () => {
    h.rpc.mockResolvedValue({ data: { total: 41, items: [bookRow] }, error: null });
    const { json } = await callTool('list_books', {
      query: 'three',
      status: 'on_hold',
      sort: 'highlights',
      limit: 1,
      offset: 5,
    });
    expect(h.rpc).toHaveBeenCalledWith('mcp_list_books', {
      p_user: USER,
      p_query: 'three',
      p_status: 'abandoned',
      p_sort: 'highlights',
      p_limit: 1,
      p_offset: 5,
    });
    expect(json()).toEqual({
      total: 41,
      next_offset: 6,
      books: [
        {
          book_id: BOOK,
          title: 'The Three-Body Problem',
          author: 'Liu Cixin',
          format: 'EPUB',
          group: 'Sci-Fi',
          status: 'on_hold',
          progress_percent: 25,
          highlight_count: 3,
          added_at: '2026-10-01T00:00:00+00:00',
          updated_at: '2026-10-02T00:00:00+00:00',
          link: `https://web.readest.com/reader/${BOOK}`,
        },
      ],
    });
  });

  it('leaves next_offset out on the last page', async () => {
    h.rpc.mockResolvedValue({ data: { total: 1, items: [bookRow] }, error: null });
    expect((await callTool('list_books')).json()).not.toHaveProperty('next_offset');
  });

  it('get_book adds the metadata, counts and notebook', async () => {
    const metadata = JSON.stringify({
      publisher: 'Chongqing Press',
      published: '2008',
      language: ['zh', 'en'],
      description: '<p>First <b>contact</b>.</p>',
      identifier: 'isbn:9787536692930',
      coverImageUrl: 'blob:x',
    });
    h.rpc.mockResolvedValue({
      data: { total: 1, items: [{ ...bookRow, metadata, notebook: '# Thoughts' }] },
      error: null,
    });
    const { json } = await callTool('get_book', { book_id: BOOK });
    expect(h.rpc).toHaveBeenCalledWith('mcp_list_books', { p_user: USER, p_book: BOOK });
    const book = json();
    expect(book).toMatchObject({
      book_id: BOOK,
      highlight_count: 3,
      note_count: 1,
      bookmark_count: 2,
      notebook: '# Thoughts',
      publisher: 'Chongqing Press',
      published: '2008',
      language: ['zh', 'en'],
      description: '<p>First <b>contact</b>.</p>',
      identifier: 'isbn:9787536692930',
    });
    expect(book).not.toHaveProperty('coverImageUrl');
  });

  it('get_book says when the library has no such book', async () => {
    const { isError, text } = await callTool('get_book', { book_id: 'nope' });
    expect(isError).toBe(true);
    expect(text).toContain('list_books');
  });

  it('list_highlights links each highlight to its place in the book', async () => {
    h.rpc.mockResolvedValue({ data: { total: 1, items: [highlightRow] }, error: null });
    const { json } = await callTool('list_highlights', {
      book_id: BOOK,
      query: 'civil',
      since: '2026-10-01',
      before: '2026-11-01T00:00:00Z',
    });
    expect(h.rpc).toHaveBeenCalledWith('mcp_list_highlights', {
      p_user: USER,
      p_book: BOOK,
      p_query: 'civil',
      p_since: '2026-10-01',
      p_before: '2026-11-01T00:00:00Z',
      p_limit: 20,
      p_offset: 0,
    });
    expect(json()).toEqual({
      total: 1,
      highlights: [
        {
          book_id: BOOK,
          book_title: 'The Three-Body Problem',
          book_author: 'Liu Cixin',
          text: 'Give civilization to the years.',
          note: 'Compare with Pascal',
          color: 'yellow',
          page: 12,
          created_at: '2026-10-02T00:00:00+00:00',
          link: `https://web.readest.com/o/book/${BOOK}/annotation/n1?cfi=${encodeURIComponent(highlightRow.cfi)}`,
        },
      ],
    });
  });

  // What users are told in Settings (MCPForm.tsx) and docs/mcp.md. A new field
  // goes on both lists before it is returned.
  it('returns the data it says it does, and nothing else', async () => {
    const book =
      'book_id title author format group status progress_percent highlight_count added_at updated_at link';
    const details =
      'note_count bookmark_count notebook subtitle publisher published language identifier subject series seriesIndex description';
    const highlight = 'book_id book_title book_author text note color page created_at link';
    const metadata = Object.fromEntries(
      `${details} coverImageUrl isbn contributor rights`.split(' ').map((field) => [field, 'x']),
    );
    const extra = { user_id: USER, meta_hash: 'x', xpointer0: 'x', style: 'x' };
    const fields = async (name: string, row: object, args?: object) => {
      h.rpc.mockResolvedValue({ data: { total: 1, items: [{ ...row, ...extra }] }, error: null });
      const result = (await callTool(name, args)).json();
      return Object.keys((result.books ?? result.highlights ?? [result])[0]).sort();
    };
    const sorted = (...lists: string[]) => lists.join(' ').split(' ').sort();

    expect(await fields('list_books', { ...bookRow, metadata })).toEqual(sorted(book));
    expect(
      await fields('get_book', { ...bookRow, metadata, notebook: 'x' }, { book_id: BOOK }),
    ).toEqual(sorted(book, details));
    expect(await fields('list_highlights', highlightRow)).toEqual(sorted(highlight));

    const doc = readFileSync('docs/mcp.md', 'utf8');
    for (const field of sorted(book, details, highlight)) expect(doc).toContain(`\`${field}\``);
  });

  it.each([
    ['list_books', { limit: 500 }, 'limit'],
    ['list_books', { statuss: 'reading' }, 'statuss'],
    ['list_highlights', { since: 'last week' }, 'since'],
    ['get_book', {}, 'book_id'],
  ])('%s explains a wrong argument so the model can fix it', async (name, args, field) => {
    const { isError, text } = await callTool(name, args);
    expect(isError).toBe(true);
    expect(text).toContain(field);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('keeps a database error out of the answer', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.rpc.mockResolvedValue({ data: null, error: { message: 'relation "books" is locked' } });
    const { isError, text } = await callTool('list_books');
    expect(isError).toBe(true);
    expect(text).not.toContain('relation');
    error.mockRestore();
  });

  it('answers an unknown tool with a protocol error', async () => {
    expect((await (await legacy('tools/call', { name: 'nope' })).json()).error.code).toBe(-32602);
  });
});

describe('/api/mcp/key', () => {
  const request = (method: string) =>
    new Request(`${URL_}/key`, { method, headers: { authorization: 'Bearer jwt' } });

  it('is only for a signed-in user, so a key cannot manage keys', async () => {
    for (const [handler, method] of [
      [keyGET, 'GET'],
      [keyPOST, 'POST'],
      [keyDELETE, 'DELETE'],
    ] as const) {
      expect((await handler(request(method))).status).toBe(401);
    }
    expect(h.calls).toEqual([]);
  });

  describe('signed in', () => {
    beforeEach(() => {
      h.validateUserAndToken.mockResolvedValue({ user: { id: USER }, token: 'jwt' });
    });

    it('tells when the key was made, never the key', async () => {
      h.keyRows['select'] = { data: { created_at: '2026-10-02T00:00:00Z' }, error: null };
      expect(await (await keyGET(request('GET'))).json()).toEqual({
        created_at: '2026-10-02T00:00:00Z',
      });
      expect(h.calls).toContainEqual(['mcp_keys', 'eq', 'user_id', USER]);
      h.keyRows['select'] = { data: null, error: null };
      expect(await (await keyGET(request('GET'))).json()).toEqual({ created_at: null });
    });

    it('makes a key, replaces the old one and stores only its hash', async () => {
      const body = await (await keyPOST(request('POST'))).json();
      expect(body.key).toMatch(/^readest_[0-9a-f]{64}$/);
      expect(h.calls).toContainEqual([
        'mcp_keys',
        'upsert',
        { user_id: USER, key_hash: sha256(body.key), created_at: body.created_at },
      ]);
      expect(JSON.stringify(h.calls)).not.toContain(body.key);
    });

    it('deletes the key of this account only', async () => {
      expect((await keyDELETE(request('DELETE'))).status).toBe(200);
      expect(h.calls).toEqual([
        ['mcp_keys', 'delete'],
        ['mcp_keys', 'eq', 'user_id', USER],
      ]);
    });

    it('reports a failed write', async () => {
      h.keyRows = {
        upsert: { data: null, error: { message: 'boom' } },
        delete: { data: null, error: { message: 'boom' } },
      };
      expect((await keyPOST(request('POST'))).status).toBe(500);
      expect((await keyDELETE(request('DELETE'))).status).toBe(500);
    });
  });
});
