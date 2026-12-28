export type CustomTranslatorType = 'openai-compatible' | 'deepl' | 'apple-intelligence';

/**
 * A user-configured translation backend. Registered alongside the built-in
 * translators as `custom:<id>`; synced as the `custom_translator` replica kind
 * with `apiKey` and `customHeaders` encrypted.
 */
export interface CustomTranslator {
  id: string;
  type: CustomTranslatorType;
  name: string;
  /** OpenAI-compatible base URL, e.g. https://api.openai.com/v1. Unused for DeepL. */
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  temperature?: number;
  /** 'off' asks the service to skip the model's thinking; unset keeps the model's default. */
  thinking?: 'off';
  /** Sent with each request; `{{session}}` is filled in. Unused for DeepL. */
  customHeaders?: Record<string, string>;
  /** JSON object put over the request body (see withExtraBody). Unused for DeepL. */
  extraBody?: string;
  disabled?: boolean;
  addedAt: number;
  updatedAt: number;
  deletedAt?: number;
  reincarnation?: string;
  lastSeenCipher?: Record<string, string>;
}

/**
 * A named system prompt for LLM translation. Supports the placeholders
 * {{sourceLang}}, {{targetLang}}, {{bookTitle}} and {{bookAuthor}}.
 */
export interface TranslationPrompt {
  id: string;
  name: string;
  systemPrompt: string;
  addedAt: number;
  updatedAt: number;
  deletedAt?: number;
  reincarnation?: string;
}
