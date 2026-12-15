import { NextResponse } from 'next/server';
import { finishAICall, refundAICall, startAICall } from '@/libs/aiCalls';
import { WEEKLY_AI_CREDITS } from '@/services/constants';
import { estimateTokens } from '@/services/xray/tokens';
import { getSubscriptionPlan, validateUserAndToken } from '@/utils/access';

// Readest Cloud's AI: an OpenAI-compatible chat completion that the app calls
// with the reader's session as its key and the feature asking as its model.
// Each request is charged credits for its tokens when its reply ends, from the
// reader's week, then from their packs; the AI service's address and key stay
// on the server. A request the AI service never answers costs nothing.

type Limits = { maxInput: number; maxOutput: number; maxMessages: number };
// What one request of each feature may ask, which bounds what it costs.
// X-Ray asks about 3,000 tokens of book text at once, with its prompt and the
// names it knows. A Context Dictionary lookup measured about 1,000 tokens in
// and at most 436 out, in English, Chinese and Japanese.
const FEATURES: Record<string, Limits> = {
  xray: { maxInput: 12_000, maxOutput: 8_192, maxMessages: 8 },
  dictionary: { maxInput: 4_000, maxOutput: 1_024, maxMessages: 4 },
};
// The AI service's route for Readest Cloud: Gemini 3.8 Flash.
const MODEL = 'readest-xray';
// Bought packs of credits come with their store products.
const PACK_CREDITS = 0;

// A credit is 10,000 tokens, an output token counting as 5: the AI service
// charges 5 times as much for one.
const credits = (inputTokens: number, outputTokens: number) =>
  (inputTokens + 5 * outputTokens) / 10_000;

const errorResponse = (error: string, status: number) => NextResponse.json({ error }, { status });

type Message = { role: string; content: string };

/** The messages to pass on, and about how many tokens they take. */
const parseMessages = (
  messages: unknown,
  limits: Limits,
): { messages: Message[]; tokens: number } | null => {
  if (!Array.isArray(messages) || !messages.length || messages.length > limits.maxMessages) {
    return null;
  }
  const valid = messages.every(
    (m) =>
      typeof m === 'object' &&
      m !== null &&
      ['system', 'user', 'assistant'].includes((m as Message).role) &&
      typeof (m as Message).content === 'string',
  );
  if (!valid) return null;
  // Only what the limits count goes on: any other field would be input too.
  const parsed = (messages as Message[]).map(({ role, content }) => ({ role, content }));
  const tokens = parsed.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  return tokens <= limits.maxInput ? { messages: parsed, tokens } : null;
};

type Usage = { prompt_tokens?: number; completion_tokens?: number };

/**
 * Charges what a reply cost: its tokens as the AI service reported them, or,
 * where it didn't, an estimate of the request and the answer.
 */
const finish = (
  callId: number,
  model: string | undefined,
  usage: Usage | undefined,
  inputTokens: number,
  answer: string,
) => {
  const input = usage?.prompt_tokens ?? inputTokens;
  const output = usage?.completion_tokens ?? estimateTokens(answer);
  return finishAICall(callId, credits(input, output), model, input, output);
};

/**
 * Passes the reply's events on as they come. A reply that answered is charged
 * when it ends; one that ends, fails or is cancelled before any answer costs
 * nothing.
 */
const chargeReply = (body: ReadableStream<Uint8Array>, callId: number, inputTokens: number) => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let answer = '';
  let model: string | undefined;
  let usage: Usage | undefined;
  let settled: Promise<void> | undefined;
  const settle = () =>
    (settled ??= answer ? finish(callId, model, usage, inputTokens, answer) : refundAICall(callId));
  const read = (line: string) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data === '[DONE]') return;
    try {
      const event = JSON.parse(data);
      const content = (event.choices ?? [])
        .map((c: { delta?: { content?: string } }) => c.delta?.content ?? '')
        .join('');
      answer += content;
      // Not from the keep-alive events some services send while the model thinks.
      if (content || event.usage) model = event.model ?? model;
      usage = event.usage ?? usage;
    } catch {
      // Not an event of ours to read; the app reads it as it is.
    }
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          read(pending);
          await settle();
          controller.close();
          return;
        }
        controller.enqueue(value);
        const lines = (pending + decoder.decode(value, { stream: true })).split('\n');
        pending = lines.pop()!;
        lines.forEach(read);
      } catch (error) {
        await settle();
        controller.error(error);
      }
    },
    async cancel(reason) {
      await settle();
      await reader.cancel(reason);
    },
  });
};

export async function POST(request: Request): Promise<Response> {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) return errorResponse('NOT_AUTHENTICATED', 403);
  const url = process.env['READEST_AI_URL'];
  const key = process.env['READEST_AI_KEY'];
  if (!url || !key) return errorResponse('NOT_CONFIGURED', 503);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return errorResponse('INVALID_INPUT', 400);
  }
  if (typeof body !== 'object' || body === null) return errorResponse('INVALID_INPUT', 400);
  const feature = typeof body['model'] === 'string' ? body['model'] : '';
  const limits = Object.hasOwn(FEATURES, feature) ? FEATURES[feature] : undefined;
  const parsed = limits && parseMessages(body['messages'], limits);
  if (!limits || !parsed) return errorResponse('INVALID_INPUT', 400);
  const { messages, tokens } = parsed;
  const stream = body['stream'] === true;
  const maxTokens = body['max_tokens'];
  const responseFormat = body['response_format'] as { type?: string } | undefined;
  const maxOutput =
    typeof maxTokens === 'number' && maxTokens > 0
      ? Math.min(maxTokens, limits.maxOutput)
      : limits.maxOutput;

  const plan = getSubscriptionPlan(token);
  const { callId, refused } = await startAICall(
    user.id,
    feature,
    credits(tokens, maxOutput),
    WEEKLY_AI_CREDITS[plan] ?? WEEKLY_AI_CREDITS.free,
    PACK_CREDITS,
  );
  if (callId === null) {
    // 429 while 8 run: the AI SDK asks again a little later. 402 when the
    // credits are used up, which asking again won't change.
    return refused === 'busy'
      ? errorResponse('TOO_MANY_REQUESTS', 429)
      : errorResponse('QUOTA_EXCEEDED', 402);
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${url.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages,
        stream,
        ...(stream && { stream_options: { include_usage: true } }),
        max_tokens: maxOutput,
        // Finding names needs no thinking; Gemini 3.8 Flash can't turn it off.
        reasoning_effort: 'low',
        ...(responseFormat?.type === 'json_object' && { response_format: { type: 'json_object' } }),
      }),
      signal: request.signal,
    });
  } catch (error) {
    await refundAICall(callId);
    console.error('AI gateway request failed:', error);
    return errorResponse('UPSTREAM_ERROR', 502);
  }
  if (!upstream.ok || !upstream.body) {
    await refundAICall(callId);
    console.error('AI gateway answered', upstream.status, await upstream.text().catch(() => ''));
    return errorResponse('UPSTREAM_ERROR', 502);
  }

  if (!stream) {
    let reply: {
      model?: string;
      choices?: { message?: { content?: string | null } }[];
      usage?: Usage;
    };
    try {
      reply = await upstream.json();
    } catch (error) {
      await refundAICall(callId);
      console.error('AI gateway reply unreadable:', error);
      return errorResponse('UPSTREAM_ERROR', 502);
    }
    const answer = (reply.choices ?? []).map((choice) => choice.message?.content ?? '').join('');
    if (!answer) {
      await refundAICall(callId);
      console.error('AI gateway reply has no answer');
      return errorResponse('UPSTREAM_ERROR', 502);
    }
    await finish(callId, reply.model, reply.usage, tokens, answer);
    return NextResponse.json(reply);
  }
  return new Response(chargeReply(upstream.body, callId, tokens), {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
  });
}
