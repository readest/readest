// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  user: { id: 'user-1' } as { id: string } | undefined,
  plan: 'free',
  callId: 7 as number | null,
  refused: null as 'credits' | 'busy' | null,
  start: vi.fn(),
  finish: vi.fn(),
  refund: vi.fn(),
}));

vi.mock('@/utils/access', () => ({
  validateUserAndToken: vi.fn(async () => (h.user ? { user: h.user, token: 'session' } : {})),
  getSubscriptionPlan: vi.fn(() => h.plan),
}));
vi.mock('@/libs/aiCalls', () => ({
  startAICall: async (...args: unknown[]) => {
    h.start(...args);
    return { callId: h.callId, refused: h.refused };
  },
  finishAICall: async (...args: unknown[]) => h.finish(...args),
  refundAICall: async (...args: unknown[]) => h.refund(...args),
}));

import { POST } from '@/app/api/ai/chat/completions/route';

const MESSAGES = [
  { role: 'system', content: 'You build a spoiler-free X-Ray.' },
  { role: 'user', content: '{"known":[],"passages":["Anna met Boris in Kazan."]}' },
];

const post = (body: unknown) =>
  POST(
    new Request('https://web.readest.com/api/ai/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer session', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

/** A reply that sends `events`, then fails if `fail` is given, else ends. */
const reply = (events: string[], fail?: Error) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const e of events) controller.enqueue(new TextEncoder().encode(`data: ${e}\n\n`));
        if (fail) controller.error(fail);
        else controller.close();
      },
    }),
  );
const KEEPALIVE = '{"model":"keepalive","choices":[]}';

const sse = (events: string[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        // Split inside an event: the reader must join lines across chunks.
        const text = events.map((e) => `data: ${e}\n\n`).join('');
        controller.enqueue(encoder.encode(text.slice(0, 40)));
        controller.enqueue(encoder.encode(text.slice(40)));
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );

const REPLY = [
  '{"model":"gemini-3.8-flash","choices":[{"delta":{"content":"{\\"entities\\": []}"}}]}',
  '{"model":"gemini-3.8-flash","choices":[],"usage":{"prompt_tokens":3170,"completion_tokens":1120}}',
  '[DONE]',
];

const fetchMock = vi.fn();
const sent = () => JSON.parse(fetchMock.mock.calls[0]![1].body as string);

beforeEach(() => {
  h.user = { id: 'user-1' };
  h.plan = 'free';
  h.callId = 7;
  h.refused = null;
  h.start.mockReset();
  h.finish.mockReset();
  h.refund.mockReset();
  fetchMock.mockReset().mockImplementation(async () => sse(REPLY));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('READEST_AI_URL', 'https://router.example/v1/');
  vi.stubEnv('READEST_AI_KEY', 'server-key');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Readest Cloud AI', () => {
  it('refuses a request without a session, and starts none', async () => {
    h.user = undefined;
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.status).toBe(403);
    expect(h.start).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 503 where no AI service is set up', async () => {
    vi.stubEnv('READEST_AI_KEY', '');
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.status).toBe(503);
    expect(h.start).not.toHaveBeenCalled();
  });

  it('refuses a body that is not an object, before it starts', async () => {
    for (const body of [null, 'xray', [1]]) expect((await post(body)).status).toBe(400);
    expect(h.start).not.toHaveBeenCalled();
  });

  it('refuses messages it can not pass on, or too long, before they start', async () => {
    for (const messages of [
      undefined,
      [],
      [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      [{ role: 'tool', content: 'hi' }],
      [{ role: 'user', content: '安'.repeat(12_001) }],
    ]) {
      expect((await post({ model: 'xray', messages, stream: true })).status).toBe(400);
    }
    const longest = [{ role: 'user', content: '安'.repeat(12_000) }];
    expect((await post({ model: 'xray', messages: longest, stream: true })).status).toBe(200);
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it('asks for a feature it knows, before it starts', async () => {
    for (const model of [undefined, 'gpt-5', 'readest-xray']) {
      expect((await post({ model, messages: MESSAGES, stream: true })).status).toBe(400);
    }
    expect(h.start).not.toHaveBeenCalled();
    await post({ model: 'dictionary', messages: MESSAGES, stream: true });
    expect(h.start).toHaveBeenCalledWith('user-1', 'dictionary', expect.any(Number), 10, 0);
    expect(sent().model).toBe('readest-xray');
  });

  // A credit is 10,000 tokens, an output token counting as 5: 1,000 tokens in
  // and the reply's limit out.
  it.each([
    [undefined, (1_000 + 5 * 1_024) / 10_000],
    [500, (1_000 + 5 * 500) / 10_000],
  ])('starts a lookup asked for %s tokens at the most it could cost', async (maxTokens, most) => {
    const messages = [{ role: 'user', content: 'a'.repeat(4_000) }];
    await post({ model: 'dictionary', messages, stream: true, max_tokens: maxTokens });
    expect(h.start.mock.calls[0]![2]).toBeCloseTo(most, 10);
  });

  // Only what the limits counted goes on: other fields would be input too.
  it('passes on only the role and content of each message', async () => {
    const extra = { function_call: { name: 'f', arguments: '安'.repeat(20_000) }, name: 'x' };
    await post({ model: 'xray', messages: [{ ...MESSAGES[0], ...extra }], stream: true });
    expect(sent().messages).toEqual([{ role: MESSAGES[0]!.role, content: MESSAGES[0]!.content }]);
  });

  // A lookup asks far less than an X-Ray batch; one feature's room isn't
  // another's.
  it('holds each feature to its own limits, before it starts', async () => {
    const long = [{ role: 'user', content: '安'.repeat(4_001) }];
    const many = Array.from({ length: 5 }, () => ({ role: 'user', content: 'hi' }));
    for (const messages of [long, many]) {
      expect((await post({ model: 'dictionary', messages, stream: true })).status).toBe(400);
    }
    expect(h.start).not.toHaveBeenCalled();
    for (const messages of [long, many]) {
      expect((await post({ model: 'xray', messages, stream: true })).status).toBe(200);
    }
    expect(h.start).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['xray', undefined, 8_192],
    ['xray', 100_000, 8_192],
    ['dictionary', undefined, 1_024],
    ['dictionary', 4_000, 1_024],
    ['dictionary', 500, 500],
  ])('caps a %s reply asked for %s tokens at %i', async (model, maxTokens, cap) => {
    await post({ model, messages: MESSAGES, stream: true, max_tokens: maxTokens });
    expect(sent().max_tokens).toBe(cap);
  });

  it.each([
    ['free', 10],
    ['plus', 100],
    ['pro', 500],
    ['purchase', 10],
  ])('charges a %s reader against %i credits a week', async (plan, credits) => {
    h.plan = plan;
    await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(h.start).toHaveBeenCalledWith('user-1', 'xray', expect.any(Number), credits, 0);
  });

  it('answers 402 when the credits are used up, and asks no AI', async () => {
    h.callId = null;
    h.refused = 'credits';
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: 'QUOTA_EXCEEDED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // 429: the AI SDK asks again a little later, by when one may have ended.
  it('answers 429 while 8 requests are running, and asks no AI', async () => {
    h.callId = null;
    h.refused = 'busy';
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'TOO_MANY_REQUESTS' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks the AI service's route with the server's key and its own limits", async () => {
    await post({
      model: 'xray',
      messages: MESSAGES,
      stream: true,
      max_tokens: 100_000,
      reasoning_effort: 'high',
      response_format: { type: 'json_object' },
      tools: [{ type: 'function' }],
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://router.example/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer server-key');
    expect(sent()).toEqual({
      model: 'readest-xray',
      messages: MESSAGES,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 8_192,
      reasoning_effort: 'low',
      response_format: { type: 'json_object' },
    });
  });

  it('keeps a lower output limit the app asks for', async () => {
    await post({ model: 'xray', messages: MESSAGES, stream: true, max_tokens: 2_000 });
    expect(sent().max_tokens).toBe(2_000);
  });

  it('streams the reply as it came, then charges what it cost', async () => {
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(h.finish).not.toHaveBeenCalled();
    expect(await res.text()).toBe(REPLY.map((e) => `data: ${e}\n\n`).join(''));
    expect(h.finish).toHaveBeenCalledWith(
      7,
      (3170 + 5 * 1120) / 10_000,
      'gemini-3.8-flash',
      3170,
      1120,
    );
    expect(h.refund).not.toHaveBeenCalled();
  });

  it('charges a reply that is not streamed what it cost', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        model: 'gemini-3.8-flash',
        choices: [{ message: { content: '{}' } }],
        usage: { prompt_tokens: 50, completion_tokens: 20 },
      }),
    );
    const res = await post({ model: 'xray', messages: MESSAGES });
    expect((await res.json()).choices[0].message.content).toBe('{}');
    expect(sent().stream).toBe(false);
    expect(sent().stream_options).toBeUndefined();
    expect(h.finish).toHaveBeenCalledWith(7, (50 + 5 * 20) / 10_000, 'gemini-3.8-flash', 50, 20);
  });

  it.each([
    ['ends without an answer', () => reply([KEEPALIVE, '[DONE]'])],
    ['fails before an answer', () => reply([KEEPALIVE], new Error('reset'))],
  ])('charges nothing when the reply %s', async (_name, upstream) => {
    fetchMock.mockImplementationOnce(async () => upstream());
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    await res.text().catch(() => {});
    expect(h.refund).toHaveBeenCalledExactlyOnceWith(7);
    expect(h.finish).not.toHaveBeenCalled();
  });

  // The AI reports its tokens at the end: an answer the app stops early is
  // charged what the request and the answer so far come to.
  it('charges nothing when the app stops before an answer, and an estimate after one', async () => {
    let res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    await res.body!.cancel();
    expect(h.refund).toHaveBeenCalledExactlyOnceWith(7);

    fetchMock.mockImplementationOnce(async () => reply([REPLY[0]!, KEEPALIVE]));
    const messages = [{ role: 'user', content: 'a'.repeat(400) }];
    res = await post({ model: 'xray', messages, stream: true });
    const body = res.body!.getReader();
    await body.read();
    await body.cancel();
    expect(h.refund).toHaveBeenCalledTimes(1);
    // 100 tokens in; '{"entities": []}' is 16 characters, 4 tokens.
    expect(h.finish).toHaveBeenCalledExactlyOnceWith(
      7,
      (100 + 5 * 4) / 10_000,
      'gemini-3.8-flash',
      100,
      4,
    );
  });

  it('charges an estimate for a reply that is not streamed and has no usage', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: 'a'.repeat(40) } }] }),
    );
    const messages = [{ role: 'user', content: 'a'.repeat(400) }];
    await post({ model: 'xray', messages });
    expect(h.finish).toHaveBeenCalledExactlyOnceWith(
      7,
      (100 + 5 * 10) / 10_000,
      undefined,
      100,
      10,
    );
  });

  it.each([
    ['is unreadable', () => new Response('{"choices": [', { status: 200 })],
    ['has no answer', () => Response.json({ choices: [{ message: { content: null } }] })],
    ['has no choices', () => Response.json({ choices: [] })],
  ])('charges nothing when a reply that is not streamed %s', async (_name, upstream) => {
    fetchMock.mockResolvedValueOnce(upstream());
    expect((await post({ model: 'xray', messages: MESSAGES })).status).toBe(502);
    expect(h.refund).toHaveBeenCalledExactlyOnceWith(7);
    expect(h.finish).not.toHaveBeenCalled();
  });

  it('charges nothing when the AI fails or can not be reached', async () => {
    fetchMock.mockResolvedValueOnce(new Response('busy', { status: 503 }));
    expect((await post({ model: 'xray', messages: MESSAGES, stream: true })).status).toBe(502);
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await post({ model: 'xray', messages: MESSAGES, stream: true })).status).toBe(502);
    expect(h.refund).toHaveBeenCalledTimes(2);
    expect(h.refund).toHaveBeenCalledWith(7);
    expect(h.finish).not.toHaveBeenCalled();
  });
});
