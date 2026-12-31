import type { ReplicaAdapter } from '@/services/sync/replicaRegistry';
import type { ReplicaRow } from '@/types/replica';
import type { CustomTTSService } from '@/types/customTTS';
import { normalizeParagraphPauseMs } from '@/services/tts/gap';
import { deserializeCustomHeaders, serializeCustomHeaders } from '@/utils/customHeaders';
import { defaultComputeId, unwrap } from './helpers';

export const CUSTOM_TTS_KIND = 'custom_tts';

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

const toService = (id: string, get: (key: string) => unknown): CustomTTSService | null => {
  const name = str(get('name'));
  const baseUrl = str(get('baseUrl'));
  const model = str(get('model'));
  if (!name || !baseUrl || !model) return null;
  const service: CustomTTSService = {
    id,
    name,
    baseUrl,
    model,
    addedAt: num(get('addedAt')) ?? Date.now(),
    updatedAt: num(get('updatedAt')) ?? Date.now(),
  };
  const apiKey = str(get('apiKey'));
  const instructions = str(get('instructions'));
  const voices = str(get('voices'));
  if (apiKey !== undefined) service.apiKey = apiKey;
  if (instructions !== undefined) service.instructions = instructions;
  if (voices !== undefined) service.voices = voices;
  const customHeaders = str(get('customHeaders'));
  const extraBody = str(get('extraBody'));
  if (customHeaders !== undefined) service.customHeaders = deserializeCustomHeaders(customHeaders);
  if (extraBody !== undefined) service.extraBody = extraBody;
  const responseFormat = get('responseFormat');
  if (responseFormat === 'mp3' || responseFormat === 'wav' || responseFormat === 'none') {
    service.responseFormat = responseFormat;
  }
  const requestText = get('requestText');
  if (requestText === 'sentence' || requestText === 'paragraph') service.requestText = requestText;
  const paragraphPauseMs = normalizeParagraphPauseMs(get('paragraphPauseMs'));
  if (paragraphPauseMs !== undefined) service.paragraphPauseMs = paragraphPauseMs;
  if (get('disabled') === true) service.disabled = true;
  return service;
};

export const customTTSAdapter: ReplicaAdapter<CustomTTSService> = {
  kind: CUSTOM_TTS_KIND,
  schemaVersion: 1,

  pack(s: CustomTTSService): Record<string, unknown> {
    const fields: Record<string, unknown> = {
      name: s.name,
      baseUrl: s.baseUrl,
      model: s.model,
      addedAt: s.addedAt,
      updatedAt: s.updatedAt,
    };
    // Always sent, so clearing one reaches other devices: fields merge per key,
    // and a key left out keeps its old value there.
    fields['instructions'] = s.instructions ?? null;
    fields['responseFormat'] = s.responseFormat ?? null;
    fields['requestText'] = s.requestText ?? null;
    fields['paragraphPauseMs'] = s.paragraphPauseMs ?? null;
    fields['voices'] = s.voices ?? null;
    fields['extraBody'] = s.extraBody ?? null;
    fields['disabled'] = s.disabled ?? false;
    // Plaintext here; replicaCryptoMiddleware encrypts (or drops) them. It takes
    // strings; cleared headers are sent as ''.
    if (s.apiKey !== undefined) fields['apiKey'] = s.apiKey;
    if (s.customHeaders) fields['customHeaders'] = serializeCustomHeaders(s.customHeaders) ?? '';
    return fields;
  },

  unpack(fields: Record<string, unknown>): CustomTTSService {
    return toService('', (key) => fields[key])!;
  },

  computeId: defaultComputeId,

  unpackRow(row: ReplicaRow): CustomTTSService | null {
    const service = toService(row.replica_id, (key) => unwrap(row.fields_jsonb[key]));
    if (service && row.reincarnation) service.reincarnation = row.reincarnation;
    return service;
  },

  encryptedFields: ['apiKey', 'customHeaders'] as const,
  secretsAddress: 'baseUrl',
};
