import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  lookupInContext: vi.fn(),
  premium: true,
  token: 'token' as string | null,
  selfHosted: false,
}));

vi.mock('@/services/dictionaries/contextDictionary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/dictionaries/contextDictionary')>()),
  lookupInContext: mocks.lookupInContext,
}));
vi.mock('@/utils/access', () => ({
  getAccessToken: async () => mocks.token,
  getSignedInToken: () => mocks.token,
  isCustomTranslatorAllowed: () => mocks.premium,
  isSelfHosted: () => mocks.selfHosted,
}));

import {
  chooseContextService,
  contextProvider,
  getAIServices,
  getAITranslator,
} from '@/services/dictionaries/providers/contextProvider';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import type { CustomTranslator } from '@/types/translation';

const llm = (id: string, patch: Partial<CustomTranslator> = {}): CustomTranslator => ({
  id,
  type: 'openai-compatible',
  name: `LLM ${id}`,
  baseUrl: 'https://llm.example.com/v1',
  model: 'gpt-test',
  addedAt: 1,
  updatedAt: 1,
  ...patch,
});

const entry = {
  headword: 'bank',
  pronunciation: '/bæŋk/',
  grammar: 'noun',
  definition: 'the land beside a river',
  explanation: 'The river side, not a money bank.',
  examples: [{ sentence: 'They sat on the bank.', explanation: 'river side' }],
  synonyms: [{ phrase: 'shore', nuance: 'seas and lakes' }],
};

const lookup = (container = document.createElement('div')) =>
  contextProvider.lookup('bank', {
    lang: 'en',
    signal: new AbortController().signal,
    container,
    selection: {
      before: 'We walked along the',
      after: 'until dusk.',
      bookTitle: 'River',
      targetLang: 'fr',
    },
  });

const setTranslators = (translators: CustomTranslator[], contextTranslatorId?: string) => {
  useCustomTranslatorStore.setState({ translators, loaded: true });
  useCustomDictionaryStore.setState((state) => ({
    settings: { ...state.settings, contextTranslatorId },
  }));
};

describe('context dictionary provider', () => {
  beforeEach(() => {
    mocks.lookupInContext.mockReset();
    mocks.premium = true;
    mocks.token = 'token';
    mocks.selfHosted = false;
  });

  // Each lookup is a call from the reader's week; the feature is the model.
  it.each([
    [
      'without an OpenAI-compatible translator',
      () => setTranslators([{ ...llm('deepl'), type: 'deepl' }, llm('off', { disabled: true })]),
    ],
    [
      'without premium',
      () => {
        mocks.premium = false;
        setTranslators([llm('a')]);
      },
    ],
  ])("asks Readest Cloud's AI %s", async (_name, arrange) => {
    arrange();
    mocks.lookupInContext.mockResolvedValue(entry);
    expect(await lookup()).toMatchObject({ ok: true, sourceLabel: 'Readest Cloud' });
    const [translator] = mocks.lookupInContext.mock.calls[0]!;
    expect(translator).toMatchObject({ id: 'readest-cloud', apiKey: 'token', model: 'dictionary' });
    expect(translator.baseUrl).toMatch(/\/api\/ai$/);
  });

  it.each([
    ['signed out', () => (mocks.token = null)],
    ['on a self-hosted server without a translator', () => (mocks.selfHosted = true)],
  ])('is unsupported %s', async (_name, arrange) => {
    arrange();
    setTranslators([]);
    expect(await lookup()).toEqual({ ok: false, reason: 'unsupported' });
    expect(mocks.lookupInContext).not.toHaveBeenCalled();
  });

  it("says when the week's calls are used up", async () => {
    setTranslators([]);
    mocks.lookupInContext.mockRejectedValue(
      Object.assign(new Error('Payment Required'), { statusCode: 402 }),
    );
    const container = document.createElement('div');
    expect((await lookup(container)).ok).toBe(true);
    expect(container.textContent).toBe("You have used this week's AI credits.");
  });

  it("keeps the reader's own AI's 402 as it is", async () => {
    setTranslators([llm('a')]);
    mocks.lookupInContext.mockRejectedValue(
      Object.assign(new Error('Insufficient credits'), { statusCode: 402 }),
    );
    const container = document.createElement('div');
    await lookup(container);
    expect(container.textContent).toBe('Context Dictionary failed: Insufficient credits');
  });

  it('asks the chosen translator with the selection context and renders the entry', async () => {
    setTranslators([llm('a'), llm('b')], 'b');
    mocks.lookupInContext.mockResolvedValue(entry);
    const container = document.createElement('div');

    const outcome = await lookup(container);

    expect(outcome).toEqual({ ok: true, headword: 'bank', sourceLabel: 'LLM b' });
    const [translator, input] = mocks.lookupInContext.mock.calls[0]!;
    expect(translator.id).toBe('b');
    expect(input).toMatchObject({
      text: 'bank',
      before: 'We walked along the',
      after: 'until dusk.',
      sourceLang: 'en',
      targetLang: 'fr',
      bookTitle: 'River',
    });
    expect(container.querySelector('h1')?.textContent).toBe('bank');
    expect(container.textContent).toContain('/bæŋk/');
    expect(container.textContent).toContain('the land beside a river');
    expect(container.textContent).toContain('They sat on the bank.');
    expect(container.textContent).toContain('shore');
  });

  it('uses a saved prompt and renders sanitized Markdown without fixed sections', async () => {
    setTranslators([llm('a')]);
    useCustomTranslatorStore.setState({
      prompts: [
        {
          id: 'history',
          name: 'History',
          systemPrompt: 'Explain etymology.',
          addedAt: 1,
          updatedAt: 1,
        },
      ],
    });
    useCustomDictionaryStore
      .getState()
      .setContextOptions({ contextPromptId: 'history', contextMaxOutputTokens: 4096 });
    mocks.lookupInContext.mockResolvedValue({
      ...entry,
      markdown:
        '## Origins\n**River** usage. <script>alert(1)</script><img src=x onerror="alert(1)">',
    });
    const container = document.createElement('div');
    expect((await lookup(container)).ok).toBe(true);
    expect(mocks.lookupInContext.mock.calls[0]![3]).toEqual({
      systemPrompt: 'Explain etymology.',
      maxOutputTokens: 4096,
      onUpdate: expect.any(Function),
    });
    expect(container.querySelector('h2')?.textContent).toBe('Origins');
    expect(container.querySelector('strong')?.textContent).toBe('River');
    expect(container.querySelector('script, [onerror]')).toBeNull();
    expect(container.textContent).not.toContain('Synonyms');
  });

  it('falls back to the built-in prompt when a saved prompt is deleted', async () => {
    setTranslators([llm('a')]);
    useCustomTranslatorStore.setState({
      prompts: [
        {
          id: 'history',
          name: 'History',
          systemPrompt: 'Explain history.',
          addedAt: 1,
          updatedAt: 2,
          deletedAt: 2,
        },
      ],
    });
    useCustomDictionaryStore.getState().setContextOptions({ contextPromptId: 'history' });
    mocks.lookupInContext.mockResolvedValue(entry);
    await lookup();
    expect(mocks.lookupInContext.mock.calls[0]![3]).toMatchObject({ systemPrompt: undefined });
  });

  it('falls back to the first translator when the chosen one is gone', async () => {
    setTranslators([llm('a')], 'deleted');
    mocks.lookupInContext.mockResolvedValue(entry);
    await lookup();
    expect(mocks.lookupInContext.mock.calls[0]![0].id).toBe('a');
  });

  it('shows why the lookup failed instead of hiding the card', async () => {
    setTranslators([llm('a')]);
    mocks.lookupInContext.mockRejectedValue(new Error('Unauthorized'));
    const container = document.createElement('div');

    const outcome = await lookup(container);

    expect(outcome.ok).toBe(true);
    expect(container.textContent).toContain('Unauthorized');
  });

  it.each([
    'The AI provider returned an invalid reply.',
    'The AI provider returned an incomplete entry.',
  ])('clears a partial entry before displaying a lookup failure: %s', async (message) => {
    setTranslators([llm('a')]);
    const container = document.createElement('div');
    mocks.lookupInContext.mockImplementation(async (_translator, _input, _signal, options) => {
      options.onUpdate(entry);
      expect(container.textContent).toContain(entry.definition);
      throw new Error(message);
    });

    expect((await lookup(container)).ok).toBe(true);
    expect(container.textContent).toContain(`Context Dictionary failed: ${message}`);
    expect(container.textContent).not.toContain(entry.definition);
    expect(container.querySelector('h1')).toBeNull();
  });

  it('leaves the next lookup content untouched when an aborted stream rejects', async () => {
    setTranslators([llm('a')]);
    const controller = new AbortController();
    const container = document.createElement('div');
    mocks.lookupInContext.mockImplementation(async (_translator, _input, _signal, options) => {
      options.onUpdate(entry);
      controller.abort();
      container.textContent = 'Next lookup';
      throw new Error('Request cancelled');
    });

    const outcome = await contextProvider.lookup('bank', { container, signal: controller.signal });
    expect(outcome.ok).toBe(false);
    expect(container.textContent).toBe('Next lookup');
  });

  it('replaces partial entries, sanitizes streamed Markdown, and ignores late updates after cancellation', async () => {
    setTranslators([llm('a')]);
    const caller = new AbortController();
    const container = document.createElement('div');
    const onUpdate = vi.fn();
    mocks.lookupInContext.mockImplementation(async (_translator, _input, _signal, options) => {
      options.onUpdate({ ...entry, markdown: '**River** <img src=x onerror="alert(1)">' });
      expect(container.querySelector('strong')?.textContent).toBe('River');
      expect(container.querySelector('[onerror]')).toBeNull();
      options.onUpdate(entry);
      expect(container.querySelectorAll('h1')).toHaveLength(1);
      caller.abort();
      options.onUpdate({ ...entry, definition: 'stale answer' });
      expect(container.textContent).not.toContain('stale answer');
      return entry;
    });
    expect(
      (await contextProvider.lookup('bank', { container, signal: caller.signal, onUpdate })).ok,
    ).toBe(false);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('does not render an entry for a lookup cancelled while it was pending', async () => {
    setTranslators([llm('a')]);
    const controller = new AbortController();
    mocks.lookupInContext.mockImplementation(async () => {
      controller.abort();
      return entry;
    });
    const container = document.createElement('div');

    const outcome = await contextProvider.lookup('bank', {
      signal: controller.signal,
      container,
    });

    expect(outcome.ok).toBe(false);
    expect(container.childElementCount).toBe(0);
  });
});

describe('the AI service of each feature', () => {
  const choose = (contextTranslatorId?: string, xrayTranslatorId?: string) =>
    useCustomDictionaryStore.setState((state) => ({
      settings: { ...state.settings, contextTranslatorId, xrayTranslatorId },
    }));
  const asked = async () => [
    (await getAITranslator('dictionary'))?.id,
    (await getAITranslator('xray'))?.id,
  ];

  beforeEach(() => {
    mocks.premium = true;
    mocks.token = 'token';
    mocks.selfHosted = false;
    useCustomTranslatorStore.setState({
      translators: [llm('a'), llm('b'), llm('off', { disabled: true })],
      loaded: true,
    });
  });

  // Settings saved before X-Ray had a choice of its own have only the first id.
  it.each([
    undefined,
    '',
    'gone',
    'off',
  ])("asks the Context Dictionary's for X-Ray while its own is %j", async (own) => {
    choose('b', own);
    expect(await asked()).toEqual(['b', 'b']);
  });

  it.each([
    [undefined, undefined, 'a'],
    ['b', undefined, 'b'],
    ['b', 'a', 'a'],
    ['readest-cloud', 'off', 'readest-cloud'],
  ])("leaves X-Ray on its service when the dictionary's changes from %j (X-Ray's: %j)", async (context, xray, kept) => {
    choose(context, xray);
    for (const id of ['readest-cloud', 'b', 'a']) {
      chooseContextService(id);
      expect(await asked()).toEqual([id, kept]);
    }
  });

  it('asks a different one for X-Ray once chosen', async () => {
    choose('b', 'a');
    expect(await asked()).toEqual(['b', 'a']);
  });

  it("asks Readest Cloud's AI where a reader with services of their own chose it", async () => {
    choose('readest-cloud');
    expect(await asked()).toEqual(['readest-cloud', 'readest-cloud']);
    choose('readest-cloud', 'b');
    expect(await asked()).toEqual(['readest-cloud', 'b']);
    choose('b', 'readest-cloud');
    expect(await asked()).toEqual(['b', 'readest-cloud']);
  });

  it("never asks another service while Readest Cloud's is chosen and signed out", async () => {
    choose('readest-cloud');
    mocks.token = null;
    mocks.premium = false;
    expect(await asked()).toEqual([undefined, undefined]);
  });

  it("asks the reader's own on a self-hosted server, which has no Readest Cloud AI", async () => {
    choose('readest-cloud', 'readest-cloud');
    mocks.selfHosted = true;
    expect(getAIServices('token').map((s) => s.id)).toEqual(['a', 'b']);
    expect(await asked()).toEqual(['a', 'a']);
  });

  it("offers Readest Cloud's AI first, and the reader's own with premium", () => {
    expect(getAIServices('token').map((s) => s.name)).toEqual([
      'Readest Cloud AI',
      'LLM a',
      'LLM b',
    ]);
    mocks.premium = false;
    expect(getAIServices('token').map((s) => s.id)).toEqual(['readest-cloud']);
    expect(getAIServices(null)).toEqual([]);
  });
});
