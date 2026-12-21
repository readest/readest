// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { generateTextMock, providerFactoryMock } = vi.hoisted(() => ({
  generateTextMock: vi.fn(),
  providerFactoryMock: vi.fn(),
}));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: generateTextMock,
}));

vi.mock('@/services/ai/providers', () => ({
  getAIProvider: providerFactoryMock,
}));

vi.mock('@/services/ai/logger', () => ({
  aiLogger: {
    provider: { init: vi.fn(), error: vi.fn() },
    chat: { context: vi.fn(), error: vi.fn(), complete: vi.fn() },
    rag: { indexError: vi.fn() },
  },
}));

import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { callDigestModel } from '@/services/ai/digest/generate';
import { modelIdFor } from '@/services/ai/providers/routing';
import { createReedyModels } from '@/services/reedy/models/registry';
import type { AISettings } from '@/services/ai/types';

const base: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true };

describe('modelIdFor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('uses the task override for the current provider', () => {
    const settings: AISettings = {
      ...base,
      provider: 'ollama',
      ollamaModel: 'llama3.2',
      taskModels: { ollama: { digest: 'qwen2.5:7b' } },
    };

    expect(modelIdFor(settings, 'digest')).toBe('qwen2.5:7b');
    expect(modelIdFor(settings, 'chat')).toBe('llama3.2');
    expect(modelIdFor(settings)).toBe('llama3.2');
  });

  test('falls back to the provider model for every provider', () => {
    expect(
      modelIdFor({
        ...base,
        provider: 'ai-gateway',
        aiGatewayModel: 'google/gemini-2.5-flash-lite',
      }),
    ).toBe('google/gemini-2.5-flash-lite');
    expect(
      modelIdFor({ ...base, provider: 'openrouter', openrouterModel: 'openai/gpt-4o-mini' }),
    ).toBe('openai/gpt-4o-mini');
  });

  test('ignores an override saved for another provider', () => {
    const settings: AISettings = {
      ...base,
      provider: 'ollama',
      ollamaModel: 'llama3.2',
      taskModels: { openrouter: { agent: 'sensenova-6.9-flash' } },
    };

    expect(modelIdFor(settings, 'agent')).toBe('llama3.2');
  });
});

describe('task routing through consumers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('the digest asks for the digest task, not the chat model', async () => {
    const getStructuredModel = vi.fn(() => 'digest-model');
    const getModel = vi.fn(() => 'chat-model');
    providerFactoryMock.mockReturnValue({ getStructuredModel, getModel });
    generateTextMock.mockResolvedValue({ text: '{"summary":"ok"}' });

    await callDigestModel({ settings: base, prompt: 'digest this' });

    expect(getStructuredModel).toHaveBeenCalledWith('digest');
    expect(getModel).not.toHaveBeenCalled();
  });

  test('Reedy builds its chat model from the agent task', () => {
    const provider = {
      getModel: vi.fn(() => 'language-model'),
      getEmbeddingModel: vi.fn(() => 'embedding-model'),
    };
    providerFactoryMock.mockReturnValue(provider);
    const settings: AISettings = {
      ...base,
      provider: 'ollama',
      ollamaModel: 'llama3.2',
      taskModels: { ollama: { agent: 'agent-model' } },
    };

    const models = createReedyModels(settings);

    expect(provider.getModel).toHaveBeenCalledWith('agent');
    expect(models.chat.id).toBe('agent-model');
  });
});
