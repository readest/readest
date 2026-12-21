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
    const recordMarkKeys = vi.fn(async () => {});
    const store: TTSCacheStore = {
      get: async () => null,
      put: async (key) => {
        stored.add(key);
      },
      recordMarkKey: async () => {},
      recordMarkKeys,
      cachedKeys: async (keys) => new Set(keys.filter((k) => stored.has(k))),
    };
    const client = new BufferedTTSClient(new CachingProvider(inner, store));
    await client.init();
    await client.warmSentence(3, 0, [{ lang: 'en', text: 'Hello there.' }]);
    const key = computeTTSCacheKey('fake', {
      lang: 'en',
      text: 'Hello there.',
      voice: 'v1',
      pitch: 1,
    });

    const cached = await client.cachedSentences(3, [
      { ordinal: 0, parts: [{ lang: 'en', text: 'Hello there.' }] },
      { ordinal: 1, parts: [{ lang: 'en', text: 'Not yet.' }] },
    ]);
    expect(cached).toEqual(new Set([0]));
    expect(recordMarkKeys).toHaveBeenCalledWith(3, [{ ordinal: 0, key, leadKeys: [] }]);
  });
});

describe('BufferedTTSClient.warmSentence on a sentence a tag splits', () => {
  const keyOf = (text: string) =>
    computeTTSCacheKey('fake', { lang: 'en', text, voice: 'v1', pitch: 1 });
  const setUp = async ({ failing = '', unstored = '' } = {}) => {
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
    const stored = new Set<string>();
    const recorded: { section: number; ordinal: number; key: string; leadKeys?: string[] }[] = [];
    const store: TTSCacheStore = {
      get: async () => null,
      put: async (key) => {
        if (key === keyOf(unstored)) throw new Error('disk full');
        stored.add(key);
      },
      cachedKeys: async (keys) => new Set(keys.filter((k) => stored.has(k))),
      recordMarkKey: async (section, ordinal, key) => {
        recorded.push({ section, ordinal, key });
      },
      recordMarkKeys: async (section, marks) => {
        for (const mark of marks) recorded.push({ section, ...mark });
      },
    };
    const client = new BufferedTTSClient(new CachingProvider(inner, store));
    await client.init();
    return { client, synthesize, recorded };
  };
  const parts = [
    { lang: 'en', text: 'Yes' },
    { lang: 'en', text: ', she said.' },
  ];

  test('synthesizes every part and records them all, as playback does', async () => {
    const { client, synthesize, recorded } = await setUp();

    await expect(client.warmSentence(2, 5, parts)).resolves.toBe(true);

    expect(synthesize.mock.calls.map(([req]) => req.text)).toEqual(['Yes', ', she said.']);
    expect(recorded).toEqual([
      { section: 2, ordinal: 5, key: keyOf(', she said.'), leadKeys: [keyOf('Yes')] },
    ]);
  });

  test('records nothing when a part fails, so the chapter stays incomplete', async () => {
    const { client, recorded } = await setUp({ failing: ', she said.' });

    await expect(client.warmSentence(2, 5, parts)).resolves.toBe(false);

    expect(recorded).toEqual([]);
  });

  test('records nothing when a part did not reach the store', async () => {
    const { client, recorded } = await setUp({ unstored: 'Yes' });

    await expect(client.warmSentence(2, 5, parts)).resolves.toBe(false);

    expect(recorded).toEqual([]);
  });
});
