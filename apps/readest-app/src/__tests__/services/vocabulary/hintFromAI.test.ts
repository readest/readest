// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ lookupInContext: vi.fn() }));
vi.mock('@/services/dictionaries/contextDictionary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/dictionaries/contextDictionary')>()),
  lookupInContext: mocks.lookupInContext,
}));
vi.mock('@/utils/access', () => ({
  getAccessToken: async () => 'token',
  getSignedInToken: () => 'token',
  isCustomTranslatorAllowed: () => true,
  isSelfHosted: () => false,
}));

import { canAskAIForHint, hintFromAI } from '@/services/vocabulary/hintSources';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import type { CustomTranslator } from '@/types/translation';

const llm = (id: string): CustomTranslator => ({
  id,
  type: 'openai-compatible',
  name: id,
  baseUrl: 'https://llm.example.com/v1',
  model: 'm',
  addedAt: 1,
  updatedAt: 1,
});

describe('a vocabulary hint from AI', () => {
  beforeEach(() => {
    mocks.lookupInContext.mockReset().mockResolvedValue({ definition: 'edge of a river' });
    useCustomTranslatorStore.setState({ translators: [llm('a'), llm('b')], loaded: true });
  });

  it.each(['a', 'b', 'readest-cloud'])("asks the Context Dictionary's service (%s)", async (id) => {
    useCustomDictionaryStore.getState().setContextTranslatorId(id);
    expect(await canAskAIForHint()).toBe(true);
    const hint = await hintFromAI('bank', undefined, 'en', 'en', new AbortController().signal);
    expect(hint).toBe('edge of a river');
    expect(mocks.lookupInContext.mock.calls.map(([service]) => service.id)).toEqual([id]);
  });
});
