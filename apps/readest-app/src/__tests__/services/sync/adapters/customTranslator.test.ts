// @vitest-environment node
import { describe, expect, test } from 'vitest';
import {
  CUSTOM_TRANSLATOR_KIND,
  TRANSLATION_PROMPT_KIND,
  customTranslatorAdapter,
  translationPromptAdapter,
} from '@/services/sync/adapters/customTranslator';
import type { CustomTranslator, TranslationPrompt } from '@/types/translation';
import type { FieldEnvelope, FieldsObject, Hlc, ReplicaRow } from '@/types/replica';

const HLC = '00000000000-00000000-dev' as Hlc;
const env = <T>(v: T): FieldEnvelope<T> => ({ v, t: HLC, s: 'dev' });

const translator: CustomTranslator = {
  id: 't-1',
  type: 'openai-compatible',
  name: 'My LLM',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-secret',
  model: 'gpt-x',
  temperature: 0.3,
  thinking: 'off',
  customHeaders: { 'X-Tenant': 'books' },
  extraBody: '{"top_p": 0.5}',
  disabled: true,
  addedAt: 1700000000000,
  updatedAt: 1700000000001,
};

const prompt: TranslationPrompt = {
  id: 'p-1',
  name: 'Literary',
  systemPrompt: 'Translate {{sourceLang}} to {{targetLang}}.',
  addedAt: 1700000000000,
  updatedAt: 1700000000001,
};

const makeRow = (kind: string, fields: FieldsObject, overrides: Partial<ReplicaRow> = {}) =>
  ({
    user_id: 'u',
    kind,
    replica_id: 'rid',
    fields_jsonb: fields,
    manifest_jsonb: null,
    deleted_at_ts: null,
    reincarnation: null,
    updated_at_ts: HLC,
    schema_version: 1,
    ...overrides,
  }) as ReplicaRow;

const envelopes = (fields: Record<string, unknown>): FieldsObject =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, env(v)]));

describe('customTranslatorAdapter', () => {
  test('kind is custom_translator and the adapter is metadata-only', () => {
    expect(customTranslatorAdapter.kind).toBe('custom_translator');
    expect(CUSTOM_TRANSLATOR_KIND).toBe('custom_translator');
    expect(customTranslatorAdapter.binary).toBeUndefined();
  });

  test('declares its secrets as encrypted fields', () => {
    expect(customTranslatorAdapter.encryptedFields).toEqual(['apiKey', 'customHeaders']);
  });

  test('pack passes apiKey through as plaintext (middleware encrypts)', () => {
    expect(customTranslatorAdapter.pack(translator)['apiKey']).toBe('sk-secret');
  });

  test('headers are packed as a string, which is what the encryption takes', () => {
    const headers = (customHeaders?: Record<string, string>) =>
      customTranslatorAdapter.pack({ ...translator, customHeaders })['customHeaders'];
    expect(headers({ 'X-Tenant': 'books' })).toBe('{"X-Tenant":"books"}');
    // Cleared here, against never received: only the first reaches other devices.
    expect(headers({})).toBe('');
    expect(headers(undefined)).toBeUndefined();
  });

  test('pack ∘ unpack round-trips every synced field', () => {
    const out = customTranslatorAdapter.unpack(customTranslatorAdapter.pack(translator));
    expect(out).toEqual({ ...translator, id: '' });
  });

  // The server merges fields per key, so a key left out of the push keeps its old value.
  test.each([
    'thinking',
    'disabled',
    'temperature',
    'extraBody',
  ] as const)('clearing %s reaches other devices', (key) => {
    const before = envelopes(customTranslatorAdapter.pack(translator));
    const after = envelopes(customTranslatorAdapter.pack({ ...translator, [key]: undefined }));
    const row = makeRow(CUSTOM_TRANSLATOR_KIND, { ...before, ...after });
    expect(customTranslatorAdapter.unpackRow(row, '')).not.toHaveProperty(key);
  });

  test('computeId is the record id', async () => {
    expect(await customTranslatorAdapter.computeId(translator)).toBe('t-1');
  });

  test('unpackRow rebuilds the translator with the replica id and reincarnation', () => {
    const fields = customTranslatorAdapter.pack(translator);
    const row = makeRow(CUSTOM_TRANSLATOR_KIND, envelopes(fields), { reincarnation: 'r1' });
    expect(customTranslatorAdapter.unpackRow(row, '')).toEqual({
      ...translator,
      id: 'rid',
      reincarnation: 'r1',
    });
  });

  test('an on-device translator syncs with only its name and temperature', () => {
    const onDevice: CustomTranslator = {
      id: 't-2',
      type: 'apple-intelligence',
      name: 'Apple Intelligence',
      temperature: 0.2,
      addedAt: 1700000000000,
      updatedAt: 1700000000001,
    };
    const row = makeRow(CUSTOM_TRANSLATOR_KIND, envelopes(customTranslatorAdapter.pack(onDevice)));
    expect(customTranslatorAdapter.unpackRow(row, '')).toEqual({ ...onDevice, id: 'rid' });
  });

  test('unpackRow returns null on missing name or invalid type', () => {
    const noName = makeRow(CUSTOM_TRANSLATOR_KIND, envelopes({ type: 'deepl' }));
    expect(customTranslatorAdapter.unpackRow(noName, '')).toBeNull();
    const badType = makeRow(CUSTOM_TRANSLATOR_KIND, envelopes({ type: 'bogus', name: 'x' }));
    expect(customTranslatorAdapter.unpackRow(badType, '')).toBeNull();
  });
});

describe('translationPromptAdapter', () => {
  test('kind is translation_prompt with no encrypted fields', () => {
    expect(translationPromptAdapter.kind).toBe('translation_prompt');
    expect(TRANSLATION_PROMPT_KIND).toBe('translation_prompt');
    expect(translationPromptAdapter.encryptedFields).toBeUndefined();
  });

  test('pack ∘ unpack round-trips', () => {
    const out = translationPromptAdapter.unpack(translationPromptAdapter.pack(prompt));
    expect(out).toEqual({ ...prompt, id: '' });
  });

  test('unpackRow rebuilds the prompt and rejects rows without a name', () => {
    const row = makeRow(TRANSLATION_PROMPT_KIND, envelopes(translationPromptAdapter.pack(prompt)));
    expect(translationPromptAdapter.unpackRow(row, '')).toEqual({ ...prompt, id: 'rid' });
    const noName = makeRow(TRANSLATION_PROMPT_KIND, envelopes({ systemPrompt: 'x' }));
    expect(translationPromptAdapter.unpackRow(noName, '')).toBeNull();
  });
});
