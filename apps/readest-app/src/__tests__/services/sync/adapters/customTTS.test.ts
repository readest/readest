// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { CUSTOM_TTS_KIND, customTTSAdapter } from '@/services/sync/adapters/customTTS';
import { KIND_ALLOWLIST } from '@/libs/replicaSchemas';
import type { CustomTTSService } from '@/types/customTTS';
import type { FieldEnvelope, FieldsObject, Hlc, ReplicaRow } from '@/types/replica';

const HLC = '00000000000-00000000-dev' as Hlc;
const env = <T>(v: T): FieldEnvelope<T> => ({ v, t: HLC, s: 'dev' });

const service: CustomTTSService = {
  id: 's-1',
  name: 'Kokoro',
  baseUrl: 'http://127.0.0.1:8880/v1',
  apiKey: 'sk-secret',
  model: 'kokoro',
  instructions: 'Calm.',
  responseFormat: 'none',
  requestText: 'paragraph',
  paragraphPauseMs: 750,
  voices: 'Kore, Puck',
  customHeaders: { 'X-Tenant': 'books' },
  extraBody: '{"voice_id": "{{voice}}"}',
  disabled: true,
  addedAt: 1700000000000,
  updatedAt: 1700000000001,
};

const row = (fields: Record<string, unknown>, overrides: Partial<ReplicaRow> = {}) =>
  ({
    user_id: 'u',
    kind: CUSTOM_TTS_KIND,
    replica_id: 'rid',
    fields_jsonb: Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [k, env(v)]),
    ) as FieldsObject,
    manifest_jsonb: null,
    deleted_at_ts: null,
    reincarnation: null,
    updated_at_ts: HLC,
    schema_version: 1,
    ...overrides,
  }) as ReplicaRow;

describe('customTTSAdapter', () => {
  test('is the metadata-only custom_tts kind with its secrets encrypted', () => {
    expect(customTTSAdapter.kind).toBe('custom_tts');
    expect(customTTSAdapter.binary).toBeUndefined();
    expect(customTTSAdapter.encryptedFields).toEqual(['apiKey', 'customHeaders']);
    expect(KIND_ALLOWLIST['custom_tts']).toBeDefined();
  });

  test('round-trips a service through pack and unpackRow', () => {
    const { id: _id, ...fields } = service;
    // A string, which is what the encryption takes.
    const customHeaders = '{"X-Tenant":"books"}';
    expect(customTTSAdapter.pack(service)).toEqual({ ...fields, customHeaders });
    const unpacked = customTTSAdapter.unpackRow(
      row(customTTSAdapter.pack(service), { replica_id: 's-1', reincarnation: 'r1' }),
      '',
    );
    expect(unpacked).toEqual({ ...service, reincarnation: 'r1' });
  });

  test('carries a cleared API key as empty', () => {
    const packed = customTTSAdapter.pack({ ...service, apiKey: '' });
    expect(packed['apiKey']).toBe('');
    const unpacked = customTTSAdapter.unpackRow(row(packed, { replica_id: 's-1' }), '');
    expect(unpacked!.apiKey).toBe('');
  });

  test('carries cleared headers as empty, and leaves out unknown ones', () => {
    const packed = customTTSAdapter.pack({ ...service, customHeaders: {} });
    expect(packed['customHeaders']).toBe('');
    expect(customTTSAdapter.unpackRow(row(packed), '')!.customHeaders).toEqual({});
    const unknown = customTTSAdapter.pack({ ...service, customHeaders: undefined });
    expect(unknown).not.toHaveProperty('customHeaders');
    expect(customTTSAdapter.unpackRow(row(unknown), '')).not.toHaveProperty('customHeaders');
  });

  test.each([
    'instructions',
    'responseFormat',
    'requestText',
    'paragraphPauseMs',
    'voices',
    'extraBody',
    'disabled',
  ] as const)('clearing %s reaches other devices', (key) => {
    const before = customTTSAdapter.pack(service);
    const after = customTTSAdapter.pack({ ...service, [key]: undefined });
    // undefined would pass `toHaveProperty` but is dropped by JSON.
    expect(after[key]).toBe(key === 'disabled' ? false : null);
    const unpacked = customTTSAdapter.unpackRow(row({ ...before, ...after }), '');
    expect(unpacked).not.toHaveProperty(key);
  });

  test('preserves an explicit 0 ms paragraph pause and ignores invalid values', () => {
    const zeroPacked = customTTSAdapter.pack({ ...service, paragraphPauseMs: 0 });
    expect(zeroPacked['paragraphPauseMs']).toBe(0);
    expect(
      customTTSAdapter.unpackRow(row(zeroPacked, { replica_id: 's-1' }), '')!.paragraphPauseMs,
    ).toBe(0);

    const invalid = customTTSAdapter.unpackRow(
      row({ ...zeroPacked, paragraphPauseMs: -50 }, { replica_id: 's-1' }),
      '',
    );
    expect(invalid).not.toHaveProperty('paragraphPauseMs');

    const clamped = customTTSAdapter.unpackRow(
      row({ ...zeroPacked, paragraphPauseMs: 2500 }, { replica_id: 's-1' }),
      '',
    );
    expect(clamped!.paragraphPauseMs).toBe(1000);
  });

  test('rejects rows without a name, base URL or model', () => {
    const { id: _id, ...fields } = service;
    for (const missing of ['name', 'baseUrl', 'model']) {
      expect(customTTSAdapter.unpackRow(row({ ...fields, [missing]: undefined }), '')).toBeNull();
    }
  });
});
