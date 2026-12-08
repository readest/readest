// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  user: { id: 'user-1' } as { id: string } | undefined,
  plan: 'free',
  callId: 7 as number | null,
  charge: vi.fn(),
  finish: vi.fn(),
  refund: vi.fn(),
}));

vi.mock('@/utils/access', () => ({
  validateUserAndToken: vi.fn(async () => (h.user ? { user: h.user, token: 'session' } : {})),
  getSubscriptionPlan: vi.fn(() => h.plan),
}));
vi.mock('@/libs/aiCalls', () => ({
  chargeAICall: async (...args: unknown[]) => {
    h.charge(...args);
    return { callId: h.callId, cycleStartedAt: '2026-12-07T00:00:00Z' };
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
  h.charge.mockReset();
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
  it('refuses a request without a session, and charges nothing', async () => {
    h.user = undefined;
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.status).toBe(403);
    expect(h.charge).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 503 where no AI service is set up', async () => {
    vi.stubEnv('READEST_AI_KEY', '');
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.status).toBe(503);
    expect(h.charge).not.toHaveBeenCalled();
  });

  it('refuses a body that is not an object, before charging a call', async () => {
    for (const body of [null, 'xray', [1]]) expect((await post(body)).status).toBe(400);
    expect(h.charge).not.toHaveBeenCalled();
  });

  it('refuses messages it can not pass on, or too long, before charging a call', async () => {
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
    expect(h.charge).toHaveBeenCalledTimes(1);
  });

  it('asks for a feature it knows, before charging a call', async () => {
    for (const model of [undefined, 'gpt-5', 'readest-xray']) {
      expect((await post({ model, messages: MESSAGES, stream: true })).status).toBe(400);
    }
    expect(h.charge).not.toHaveBeenCalled();
    await post({ model: 'dictionary', messages: MESSAGES, stream: true });
    expect(h.charge).toHaveBeenCalledWith('user-1', 'dictionary', 1, 10, 0);
    expect(sent().model).toBe('readest-xray');
  });

  // Only what the limits counted goes on: other fields would be input too.
  it('passes on only the role and content of each message', async () => {
    const extra = { function_call: { name: 'f', arguments: '安'.repeat(20_000) }, name: 'x' };
    await post({ model: 'xray', messages: [{ ...MESSAGES[0], ...extra }], stream: true });
    expect(sent().messages).toEqual([{ role: MESSAGES[0]!.role, content: MESSAGES[0]!.content }]);
  });

  // A lookup asks far less than an X-Ray batch; one feature's room isn't
  // another's.
  it('holds each feature to its own limits, before charging a call', async () => {
    const long = [{ role: 'user', content: '安'.repeat(4_001) }];
    const many = Array.from({ length: 5 }, () => ({ role: 'user', content: 'hi' }));
    for (const messages of [long, many]) {
      expect((await post({ model: 'dictionary', messages, stream: true })).status).toBe(400);
    }
    expect(h.charge).not.toHaveBeenCalled();
    for (const messages of [long, many]) {
      expect((await post({ model: 'xray', messages, stream: true })).status).toBe(200);
    }
    expect(h.charge).toHaveBeenCalledTimes(2);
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
  ])('charges a %s reader against %i calls a week', async (plan, calls) => {
    h.plan = plan;
    await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(h.charge).toHaveBeenCalledWith('user-1', 'xray', 1, calls, 0);
  });

  it('answers 402 when the calls are used up, and asks no AI', async () => {
    h.callId = null;
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: 'QUOTA_EXCEEDED' });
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

  it('streams the reply as it came, then records its tokens', async () => {
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(h.finish).not.toHaveBeenCalled();
    expect(await res.text()).toBe(REPLY.map((e) => `data: ${e}\n\n`).join(''));
    expect(h.finish).toHaveBeenCalledWith(7, 'gemini-3.8-flash', 3170, 1120);
    expect(h.refund).not.toHaveBeenCalled();
  });

  it('records the tokens of a reply that is not streamed', async () => {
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
    expect(h.finish).toHaveBeenCalledWith(7, 'gemini-3.8-flash', 50, 20);
  });

  it.each([
    ['ends without an answer', () => reply([KEEPALIVE, '[DONE]'])],
    ['fails before an answer', () => reply([KEEPALIVE], new Error('reset'))],
  ])('gives the call back when the reply %s', async (_name, upstream) => {
    fetchMock.mockImplementationOnce(async () => upstream());
    const res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    await res.text().catch(() => {});
    expect(h.refund).toHaveBeenCalledExactlyOnceWith(7);
    expect(h.finish).not.toHaveBeenCalled();
  });

  it('gives the call back when the app stops before an answer, and keeps it after one', async () => {
    let res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    await res.body!.cancel();
    expect(h.refund).toHaveBeenCalledExactlyOnceWith(7);

    fetchMock.mockImplementationOnce(async () => reply([REPLY[0]!, KEEPALIVE]));
    res = await post({ model: 'xray', messages: MESSAGES, stream: true });
    const body = res.body!.getReader();
    await body.read();
    await body.cancel();
    expect(h.refund).toHaveBeenCalledTimes(1);
    expect(h.finish).toHaveBeenCalledExactlyOnceWith(7, 'gemini-3.8-flash', undefined, undefined);
  });

  it.each([
    ['is unreadable', () => new Response('{"choices": [', { status: 200 })],
    ['has no answer', () => Response.json({ choices: [{ message: { content: null } }] })],
    ['has no choices', () => Response.json({ choices: [] })],
  ])('gives the call back when a reply that is not streamed %s', async (_name, upstream) => {
    fetchMock.mockResolvedValueOnce(upstream());
    expect((await post({ model: 'xray', messages: MESSAGES })).status).toBe(502);
    expect(h.refund).toHaveBeenCalledExactlyOnceWith(7);
    expect(h.finish).not.toHaveBeenCalled();
  });

  it('gives the call back when the AI fails or can not be reached', async () => {
    fetchMock.mockResolvedValueOnce(new Response('busy', { status: 503 }));
    expect((await post({ model: 'xray', messages: MESSAGES, stream: true })).status).toBe(502);
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await post({ model: 'xray', messages: MESSAGES, stream: true })).status).toBe(502);
    expect(h.refund).toHaveBeenCalledTimes(2);
    expect(h.refund).toHaveBeenCalledWith(7);
    expect(h.finish).not.toHaveBeenCalled();
  });
});
