import { GATEWAY_MODELS } from '../constants';
import type { AISettings, AITask } from '../types';

export const DEFAULT_OLLAMA_MODEL = 'llama3.2';
export const DEFAULT_OPENROUTER_MODEL = 'openai/gpt-4o-mini';

/**
 * The model id a provider uses for a task: the task's override when one is
 * set for the current provider, otherwise the provider's main model.
 *
 * Pure so callers that need the id without building the model (the Reedy
 * registry, the settings panel) resolve it the same way providers do.
 */
export function modelIdFor(settings: AISettings, task: AITask = 'chat'): string {
  const override = settings.taskModels?.[settings.provider]?.[task];
  if (override) return override;
  switch (settings.provider) {
    case 'ollama':
      return settings.ollamaModel || DEFAULT_OLLAMA_MODEL;
    case 'ai-gateway':
      return settings.aiGatewayModel || GATEWAY_MODELS.GEMINI_FLASH_LITE;
    case 'openrouter':
      return settings.openrouterModel || DEFAULT_OPENROUTER_MODEL;
  }
}
