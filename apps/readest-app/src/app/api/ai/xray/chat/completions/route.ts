import { NextResponse } from 'next/server';
import { chargeAICall, finishAICall, refundAICall } from '@/libs/aiCalls';
import { WEEKLY_AI_CALLS } from '@/services/constants';
import { estimateTokens } from '@/services/xray/tokens';
import { getSubscriptionPlan, validateUserAndToken } from '@/utils/access';

// Readest Cloud's AI for X-Ray: an OpenAI-compatible chat completion that the
// app calls with the reader's session as its key. Each request is one call
// from the reader's week, then from their packs; the AI service's address and
// key stay on the server. A call the AI service never answers is given back.

// X-Ray asks about 3,000 tokens of book text at once, with its prompt and the
// names it knows: this leaves room for those and bounds what one call costs.
const MAX_INPUT_TOKENS = 12_000;
const MAX_OUTPUT_TOKENS = 8_192;
const MAX_MESSAGES = 8;
// The AI service's route for X-Ray: Gemini 3.8 Flash.
const MODEL = 'readest-xray';
// Bought packs of calls come with their store products.
const PACK_CALLS = 0;

const errorResponse = (error: string, status: number) => NextResponse.json({ error }, { status });

type Message = { role: string; content: string };

const parseMessages = (messages: unknown): Message[] | null => {
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) return null;
  const valid = messages.every(
    (m) =>
      typeof m === 'object' &&
      m !== null &&
      ['system', 'user', 'assistant'].includes((m as Message).role) &&
      typeof (m as Message).content === 'string',
  );
  if (!valid) return null;
  const tokens = (messages as Message[]).reduce((sum, m) => sum + estimateTokens(m.content), 0);
  return tokens <= MAX_INPUT_TOKENS ? (messages as Message[]) : null;
};

/** Passes the reply's events on as they come, and records its tokens when it ends. */
const recordUsage = (body: ReadableStream<Uint8Array>, callId: number) => {
  const decoder = new TextDecoder();
  let pending = '';
  let model: string | undefined;
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  const read = (line: string) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data === '[DONE]') return;
    try {
      const event = JSON.parse(data);
      model = event.model ?? model;
      usage = event.usage ?? usage;
    } catch {
      // Not an event of ours to read; the app reads it as it is.
    }
  };
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
        pending = lines.pop()!;
        lines.forEach(read);
      },
      async flush() {
        read(pending);
        await finishAICall(callId, model, usage?.prompt_tokens, usage?.completion_tokens);
      },
    }),
  );
};

export async function POST(request: Request): Promise<Response> {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) return errorResponse('NOT_AUTHENTICATED', 403);
  const url = process.env['AI_GATEWAY_XRAY_URL'];
  const key = process.env['AI_GATEWAY_XRAY_KEY'];
  if (!url || !key) return errorResponse('NOT_CONFIGURED', 503);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return errorResponse('INVALID_INPUT', 400);
  }
  const messages = parseMessages(body['messages']);
  if (!messages) return errorResponse('INVALID_INPUT', 400);
  const stream = body['stream'] === true;
  const maxTokens = body['max_tokens'];
  const responseFormat = body['response_format'] as { type?: string } | undefined;

  const plan = getSubscriptionPlan(token);
  const { callId } = await chargeAICall(
    user.id,
    'xray',
    WEEKLY_AI_CALLS[plan] ?? WEEKLY_AI_CALLS.free,
    PACK_CALLS,
  );
  // 402, not 429: the AI SDK asks again after a 429, and the answer won't change.
  if (callId === null) return errorResponse('QUOTA_EXCEEDED', 402);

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
        max_tokens:
          typeof maxTokens === 'number' && maxTokens > 0
            ? Math.min(maxTokens, MAX_OUTPUT_TOKENS)
            : MAX_OUTPUT_TOKENS,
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
    const reply = await upstream.json();
    await finishAICall(
      callId,
      reply.model,
      reply.usage?.prompt_tokens,
      reply.usage?.completion_tokens,
    );
    return NextResponse.json(reply);
  }
  return new Response(recordUsage(upstream.body, callId), {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
  });
}
