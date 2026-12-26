import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  allowed: true,
  own: [] as { id: string; type: string }[],
  xray: undefined as { id: string } | undefined,
  chosen: undefined as string | undefined,
}));
vi.mock('@/utils/access', () => ({
  getSignedInToken: () => 'token',
  isCustomTranslatorAllowed: () => state.allowed,
}));
vi.mock('@/store/customTranslatorStore', () => ({ getLLMTranslators: () => state.own }));
vi.mock('@/services/dictionaries/providers/contextProvider', () => ({
  getAIService: (feature: string) => (feature === 'xray' ? state.xray : undefined),
}));

vi.mock('@/store/customDictionaryStore', () => ({
  useCustomDictionaryStore: {
    getState: () => ({ settings: { speakerTranslatorId: state.chosen } }),
  },
}));

import { getSpeakerAI } from '@/services/tts/speakerAI';

describe('the AI service asked who speaks', () => {
  beforeEach(() => {
    state.allowed = true;
    state.own = [
      { id: 'phone', type: 'apple-intelligence' },
      { id: 'one', type: 'openai-compatible' },
      { id: 'two', type: 'openai-compatible' },
    ];
    state.xray = { id: 'two' };
    state.chosen = undefined;
  });

  test('is the one chosen for it', () => {
    state.chosen = 'one';
    expect(getSpeakerAI()?.id).toBe('one');
  });

  test.each(['gone', 'phone'])('is not the chosen one when that is %s', (id) => {
    state.chosen = id;
    expect(getSpeakerAI()?.id).toBe('two');
  });

  test('is the one X-Ray uses', () => {
    expect(getSpeakerAI()?.id).toBe('two');
  });

  test.each(['readest-cloud', 'phone'])('is the first own one when X-Ray uses %s', (id) => {
    state.xray = { id };
    expect(getSpeakerAI()?.id).toBe('one');
  });

  test('is none without an own one, or without the plan for it', () => {
    state.own = [{ id: 'phone', type: 'apple-intelligence' }];
    expect(getSpeakerAI()).toBeUndefined();
    state.own = [{ id: 'one', type: 'openai-compatible' }];
    state.allowed = false;
    expect(getSpeakerAI()).toBeUndefined();
  });
});
