// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';

// Enter the module graph at EdgeTTSClient: constants.ts circularly imports it
// for DEFAULT_SENTENCE_GAP_SEC, and entering at BufferedTTSClient leaves the
// base class undefined when `EdgeTTSClient extends BufferedTTSClient` runs.
import '@/services/tts/EdgeTTSClient';
import { BufferedTTSClient } from '@/services/tts/BufferedTTSClient';
import { CachingProvider, computeTTSCacheKey, TTSCacheStore } from '@/services/tts/providers/cache';
import { SpeechSynthesisPermanentError, type SpeechProvider } from '@/services/tts/providers/types';

describe('BufferedTTSClient.warmSentence', () => {
  test('an already-aborted warm returns false and records no mark', async () => {
    // Cancelling a download aborts the signal; #synthesizeWithRetry then
    // returns undefined without throwing. warmSentence must report the
    // sentence as not cached and record nothing — a mark recorded for an
    // unsynthesized sentence inflates progress and violates its contract.
    const synthesize = vi.fn(
      async (): Promise<{ audio: ArrayBuffer; boundaries: never[] }> => ({
        audio: new ArrayBuffer(4),
        boundaries: [],
      }),
    );
    const inner: SpeechProvider = {
      id: 'fake',
      label: 'Fake',
      init: async () => true,
      getAllVoices: async () => [{ id: 'v1', name: 'Voice 1', lang: 'en' }],
      synthesize,
    };
    const recordMarkKey = vi.fn(async () => {});
    const store: TTSCacheStore = {
      get: async () => null,
      put: async () => {},
      recordMarkKey,
    };
    const client = new BufferedTTSClient(new CachingProvider(inner, store));
    await client.init();
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.warmSentence(0, 0, [{ lang: 'en', text: 'Hello there.' }], controller.signal),
    ).resolves.toBe(false);
    expect(synthesize).not.toHaveBeenCalled();
    expect(recordMarkKey).not.toHaveBeenCalled();
  });
});

describe('BufferedTTSClient.cachedSentences', () => {
  test('finds stored sentences under the same keys warmSentence records', async () => {
    const inner: SpeechProvider = {
      id: 'fake',
      label: 'Fake',
      init: async () => true,
      getAllVoices: async () => [{ id: 'v1', name: 'Voice 1', lang: 'en' }],
      synthesize: async () => ({ audio: new ArrayBuffer(4), boundaries: [] }),
    };
    const stored = new Set<string>();
    const recordMarkKey = vi.fn(async (_s: number, _o: number, key: string) => {
      stored.add(key);
    });
    const recordMarkKeys = vi.fn(async () => {});
    const store: TTSCacheStore = {
      get: async () => null,
      put: async () => {},
      recordMarkKey,
      recordMarkKeys,
      cachedKeys: async (keys) => new Set(keys.filter((k) => stored.has(k))),
    };
    const client = new BufferedTTSClient(new CachingProvider(inner, store));
    await client.init();
    await client.warmSentence(3, 0, [{ lang: 'en', text: 'Hello there.' }]);
    const key = recordMarkKey.mock.calls[0]![2];

    const cached = await client.cachedSentences(3, [
      { ordinal: 0, parts: [{ lang: 'en', text: 'Hello there.' }] },
      { ordinal: 1, parts: [{ lang: 'en', text: 'Not yet.' }] },
    ]);
    expect(cached).toEqual(new Set([0]));
    expect(recordMarkKeys).toHaveBeenCalledWith(3, [{ ordinal: 0, key }]);
  });
});

describe('BufferedTTSClient.warmSentence on a sentence a tag splits', () => {
  const setUp = async (failing: string) => {
    const synthesize = vi.fn(async (req: { text: string }) => {
      if (req.text === failing) throw new SpeechSynthesisPermanentError('no audio');
      return { audio: new ArrayBuffer(4), boundaries: [] };
    });
    const inner: SpeechProvider = {
      id: 'fake',
      label: 'Fake',
      init: async () => true,
      getAllVoices: async () => [{ id: 'v1', name: 'Voice 1', lang: 'en' }],
      synthesize,
    };
    const recordMarkKey = vi.fn(async () => {});
    const store: TTSCacheStore = { get: async () => null, put: async () => {}, recordMarkKey };
    const client = new BufferedTTSClient(new CachingProvider(inner, store));
    await client.init();
    return { client, synthesize, recordMarkKey };
  };
  const parts = [
    { lang: 'en', text: 'Yes' },
    { lang: 'en', text: ', she said.' },
  ];

  test('synthesizes every part and records the last, as playback does', async () => {
    const { client, synthesize, recordMarkKey } = await setUp('');

    await expect(client.warmSentence(2, 5, parts)).resolves.toBe(true);

    expect(synthesize.mock.calls.map(([req]) => req.text)).toEqual(['Yes', ', she said.']);
    expect(recordMarkKey).toHaveBeenCalledTimes(1);
    expect(recordMarkKey).toHaveBeenCalledWith(
      2,
      5,
      computeTTSCacheKey('fake', { lang: 'en', text: ', she said.', voice: 'v1', pitch: 1 }),
    );
  });

  test('records nothing when a part fails, so the chapter stays incomplete', async () => {
    const { client, recordMarkKey } = await setUp(', she said.');

    await expect(client.warmSentence(2, 5, parts)).resolves.toBe(false);

    expect(recordMarkKey).not.toHaveBeenCalled();
  });
});
