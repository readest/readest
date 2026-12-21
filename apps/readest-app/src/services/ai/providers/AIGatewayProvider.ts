import { createGateway } from 'ai';
import type { LanguageModel, EmbeddingModel } from 'ai';
import type { AIProvider, AISettings, AITask, AIProviderName } from '../types';
import { aiLogger } from '../logger';
import { AI_TIMEOUTS } from '../utils/retry';
import { getAIFetch } from '../utils/httpFetch';
import { modelIdFor } from './routing';

/** Vercel AI Gateway with the reader's own key, called from their device. */
export class AIGatewayProvider implements AIProvider {
  id: AIProviderName = 'ai-gateway';
  name = 'AI Gateway (Cloud)';
  requiresAuth = true;

  private settings: AISettings;
  private gateway: ReturnType<typeof createGateway>;

  constructor(settings: AISettings) {
    this.settings = settings;
    if (!settings.aiGatewayApiKey) {
      throw new Error('AI Gateway API key required');
    }
    this.gateway = createGateway({ apiKey: settings.aiGatewayApiKey, fetch: getAIFetch() });
    aiLogger.provider.init('ai-gateway', modelIdFor(settings));
  }

  getModel(task: AITask = 'chat'): LanguageModel {
    return this.gateway(modelIdFor(this.settings, task));
  }

  getEmbeddingModel(): EmbeddingModel {
    return this.gateway.embeddingModel(
      this.settings.aiGatewayEmbeddingModel || 'openai/text-embedding-3-small',
    );
  }

  async isAvailable(): Promise<boolean> {
    return !!this.settings.aiGatewayApiKey;
  }

  async healthCheck(): Promise<boolean> {
    if (!this.settings.aiGatewayApiKey) return false;

    // getCredits takes no signal, so the check's own fetch carries one. A
    // cleared timer, not AbortSignal.timeout: a late abort breaks tauriFetch.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUTS.HEALTH_CHECK);
    const httpFetch = getAIFetch();
    const probe = createGateway({
      apiKey: this.settings.aiGatewayApiKey,
      fetch: (input, init) => httpFetch(input, { ...init, signal: controller.signal }),
    });
    try {
      aiLogger.provider.init('ai-gateway', 'healthCheck starting');
      // The balance answers only for a valid key, and spends no tokens.
      await probe.getCredits();
      aiLogger.provider.init('ai-gateway', 'healthCheck success');
      return true;
    } catch (e) {
      aiLogger.provider.error('ai-gateway', `healthCheck failed: ${(e as Error).message}`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
