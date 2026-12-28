// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

import { fetchOpenRouterModels } from '@/services/ai/providers/OpenRouterProvider';
import {
  createOpenAICompatibleTranslator,
  generateChatText,
} from '@/services/translators/custom/openaiCompatible';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import type { CustomTranslator } from '@/types/translation';

const config = (extra: Partial<CustomTranslator> = {}): CustomTranslator => ({
  id: 't',
  type: 'openai-compatible',
  name: 'LLM',
  baseUrl: 'https://llm.example.com/v1',
  apiKey: 'sk-test',
  model: `model-${Math.random()}`,
  addedAt: 0,
  updatedAt: 0,
  ...extra,
});

const reply = (content: string) =>
  Response.json({
    id: 'x',
    object: 'chat.completion',
    created: 0,
    model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  });

const inits = () => fetchMock.mock.calls.map(([, init]) => init as RequestInit);
const sent = (name: string) => inits().map((init) => new Headers(init.headers).get(name));
const bodies = () => inits().map((init) => JSON.parse(init.body as string));

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => reply('Bonjour'));
});

describe('custom headers of an AI service', () => {
  it('are sent with each request, beside the API key', async () => {
    const translator = createOpenAICompatibleTranslator(
      config({ customHeaders: { 'X-Tenant': 'books' } }),
    );
    await translator.translate(['Hello'], 'en', 'fr');
    expect(sent('x-tenant')).toEqual(['books']);
    expect(sent('authorization')).toEqual(['Bearer sk-test']);
  });

  it('replace the header made from the API key, however it is spelled', async () => {
    const translator = createOpenAICompatibleTranslator(
      config({ customHeaders: { authorization: 'Token abc' } }),
    );
    await translator.translate(['Hello'], 'en', 'fr');
    expect(sent('authorization')).toEqual(['Token abc']);
  });

  it('are sent when the models are listed', async () => {
    fetchMock.mockImplementation(async () => Response.json({ data: [{ id: 'm' }] }));
    await fetchOpenRouterModels('https://llm.example.com/v1', 'sk-test', undefined, {
      'X-Tenant': 'books',
      authorization: 'Token abc',
    });
    expect(sent('x-tenant')).toEqual(['books']);
    expect(sent('authorization')).toEqual(['Token abc']);
  });
});

describe('{{session}}', () => {
  const customHeaders = { 'x-session': 'id-{{session}}' };
  const ID = /^id-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

  it('stays the same through one book, with its one-by-one retries', async () => {
    // Two texts answered as one: each is asked again on its own.
    const translator = createOpenAICompatibleTranslator(config({ customHeaders }));
    const book = { bookTitle: 'Candide' };
    await translator.translate(['One', 'Two'], 'en', 'fr', null, false, undefined, book);
    await translator.translate(['Three'], 'en', 'fr', null, false, undefined, book);
    const ids = sent('x-session');
    expect(ids).toHaveLength(4);
    expect(ids[0]).toMatch(ID);
    expect(new Set(ids).size).toBe(1);
  });

  it('is another one for another book, and for the next run', async () => {
    const run = (translator = createOpenAICompatibleTranslator(config({ customHeaders }))) => ({
      translate: (bookTitle: string) =>
        translator.translate(['Hi'], 'en', 'fr', null, false, undefined, { bookTitle }),
    });
    const first = run();
    await first.translate('Candide');
    await first.translate('Zadig');
    await run().translate('Candide');
    expect(new Set(sent('x-session')).size).toBe(3);
  });

  it('is another one for another book when the prompt names neither', async () => {
    const prompt = { id: 'plain', name: 'Plain', systemPrompt: 'Translate.' };
    useCustomTranslatorStore.setState({ prompts: [{ ...prompt, addedAt: 0, updatedAt: 0 }] });
    const translator = createOpenAICompatibleTranslator(config({ customHeaders }));
    const translate = (bookTitle: string) =>
      translator.translate(['Hi'], 'en', 'fr', null, false, undefined, {
        promptId: 'plain',
        bookTitle,
      });
    // Both open side by side.
    await Promise.all([translate('Candide'), translate('Zadig')]);
    await translate('Candide');
    const ids = sent('x-session');
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(2);
    expect(ids[2]).toBe(ids[0]);
  });

  // crypto.randomUUID is missing on plain-HTTP origins, such as a self-hosted
  // server on the local network.
  it('needs no secure origin', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    try {
      const translator = createOpenAICompatibleTranslator(config({ customHeaders }));
      await translator.translate(['Hello'], 'en', 'fr');
      await generateChatText(config({ customHeaders }), {
        system: 's',
        prompt: 'p',
        maxRetries: 0,
        abortSignal: new AbortController().signal,
      });
    } finally {
      vi.unstubAllGlobals();
    }
    for (const id of sent('x-session')) expect(id).toMatch(ID);
    expect(sent('x-session')).toHaveLength(2);
  });

  it('is a new one for each request of the other AI features', async () => {
    const options = { system: 's', prompt: 'p', maxRetries: 0 };
    const service = config({ customHeaders });
    for (let i = 0; i < 2; i++) {
      await generateChatText(service, { ...options, abortSignal: new AbortController().signal });
    }
    const ids = sent('x-session');
    expect(ids[0]).toMatch(ID);
    expect(ids[1]).toMatch(ID);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe('extra request fields of an AI service', () => {
  it('are added to the request, over the fields Readest sends', async () => {
    const extraBody =
      '{"top_p": 0.5, "reasoning_effort": "low", "metadata": {"id": "{{session}}"}}';
    const translator = createOpenAICompatibleTranslator(
      config({ thinking: 'off', extraBody, customHeaders: { 'x-session': '{{session}}' } }),
    );
    await translator.translate(['Hello'], 'en', 'fr');
    expect(bodies()[0]).toMatchObject({
      top_p: 0.5,
      reasoning_effort: 'low',
      metadata: { id: sent('x-session')[0] },
    });
    expect(bodies()[0].messages).toHaveLength(2);
  });

  it('leave out a field set to null', async () => {
    const translator = createOpenAICompatibleTranslator(
      config({ temperature: 0.3, extraBody: '{"temperature": null}' }),
    );
    await translator.translate(['Hello'], 'en', 'fr');
    expect(bodies()[0]).not.toHaveProperty('temperature');
  });

  it('make other translations, cached apart from those without them', () => {
    const key = (extraBody?: string) =>
      createOpenAICompatibleTranslator(config({ model: 'm', extraBody })).getCacheKey!('en', 'fr');
    expect(new Set([key(), key('{"model": "a"}'), key('{"model": "b"}')]).size).toBe(3);
  });

  it('are not blamed on the thinking switch once they are removed', async () => {
    const service = config({ thinking: 'off', extraBody: '{"budget": 1}' });
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      return 'budget' in body && 'reasoning_effort' in body
        ? Response.json({ error: { message: 'Not both' } }, { status: 400 })
        : reply('Bonjour');
    });
    await createOpenAICompatibleTranslator(service).translate(['Hello'], 'en', 'fr');
    const without = { ...service, extraBody: undefined };
    await createOpenAICompatibleTranslator(without).translate(['Hello'], 'en', 'fr');
    expect(bodies().map((b) => b.reasoning_effort)).toEqual(['none', undefined, 'none']);
  });
});
