// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

// Enter the BufferedTTSClient <-> constants import cycle where the app does.
import '@/services/environment';
import { BufferedTTSClient } from '@/services/tts/BufferedTTSClient';
import { CachingProvider } from '@/services/tts/providers/cache';
import { OpenAICompatibleSpeechProvider } from '@/services/tts/providers/openaiCompatible';
import type { TTSMessageEvent } from '@/services/tts/TTSClient';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { MULTILINGUAL_LANG } from '@/services/tts/types';
import type { CustomTTSService } from '@/types/customTTS';
import { FakeAudioContext } from './tts-fake-audio';

const VOICES: Record<string, string[]> = { a: ['nova', 'onyx'], b: ['af_bella', 'zf_xiaobei'] };

const service = (id: string): CustomTTSService => ({
  id,
  name: `Service ${id}`,
  baseUrl: `https://${id}.example.com/v1`,
  model: 'tts-1',
  addedAt: 1,
  updatedAt: 1,
});

fetchMock.mockImplementation(async (url: string) => {
  const host = new URL(url).hostname.split('.')[0]!;
  return Response.json({ voices: VOICES[host] });
});

describe('BufferedTTSClient over custom TTS services', () => {
  it("offers each service's voices for the book language, and its multilingual ones", async () => {
    const services = [service('a'), service('b')];
    const provider = new OpenAICompatibleSpeechProvider(
      () => services,
      async () => true,
    );
    const store = { get: async () => null, put: async () => {} };
    const client = new BufferedTTSClient(new CachingProvider(provider, store));
    expect(await client.init()).toBe(true);
    expect(client.name).toBe('custom-tts');
    const ids = async (lang: string) =>
      (await client.getVoices(lang)).map((g) => [g.id, g.voices.map((v) => v.id), g.disabled]);
    expect(await ids('en')).toEqual([
      ['custom-tts:a', ['a:nova', 'a:onyx'], false],
      ['custom-tts:b', ['b:af_bella'], false],
    ]);
    expect(await ids('zh-CN')).toEqual([
      ['custom-tts:a', ['a:nova', 'a:onyx'], false],
      ['custom-tts:b', ['b:zf_xiaobei'], false],
    ]);
    expect(await ids('de')).toEqual([
      ['custom-tts:a', ['a:nova', 'a:onyx'], false],
      ['custom-tts:b', [], false],
    ]);
    expect(await client.getVoiceIdFromLang('zh')).toBe('a:nova');
  });

  it('falls back to a voice of any service that reads the book language', async () => {
    // Service b lists first but has no German voice; service a's read any language.
    const provider = new OpenAICompatibleSpeechProvider(
      () => [service('b'), service('a')],
      async () => true,
    );
    const client = new BufferedTTSClient(provider);
    await client.init();
    expect(await client.getVoiceIdFromLang('de')).toBe('a:nova');
  });

  it('reads every language with the chosen multilingual voice', async () => {
    const provider = new OpenAICompatibleSpeechProvider(
      () => [service('a'), service('b')],
      async () => true,
    );
    const client = new BufferedTTSClient(provider);
    await client.init();
    const onyx = (await client.getAllVoices()).find((v) => v.id === 'a:onyx')!;
    expect(onyx.lang).toBe(MULTILINGUAL_LANG);
    // What the voice picker does: remember the voice under its own language.
    TTSUtils.setPreferredVoice(client.name, onyx.lang, onyx.id);
    for (const lang of ['en', 'ja', 'es']) {
      expect(await client.getVoiceIdFromLang(lang)).toBe('a:onyx');
    }
  });

  it('follows a saved ElevenLabs voice to its replacement once it is no longer offered', async () => {
    const george = 'el:JBFqnCBsd6RMkjVDRZzb';
    const chosen = async (response: () => Response) => {
      localStorage.clear();
      fetchMock.mockImplementationOnce(async () => response());
      const provider = new OpenAICompatibleSpeechProvider(
        () => [{ ...service('el'), baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'key' }],
        async () => true,
      );
      const store = { get: async () => null, put: async () => {} };
      const client = new BufferedTTSClient(new CachingProvider(provider, store));
      await client.init();
      TTSUtils.setPreferredVoice(client.name, MULTILINGUAL_LANG, george);
      return client.getVoiceIdFromLang('en');
    };
    // The list can't be read: George's replacement, not the first voice.
    expect(await chosen(() => new Response('missing_permissions', { status: 401 }))).toBe(
      'el:6WwXjDDEMyNmFG95zycZ',
    );
    // The account still lists George.
    const listed = [{ voice_id: 'other' }, { voice_id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George' }];
    expect(await chosen(() => Response.json({ voices: listed }))).toBe(george);
    localStorage.clear();
  });

  it('sends the text as the book shows it, not escaped for SSML', async () => {
    const provider = new OpenAICompatibleSpeechProvider(
      () => [service('a')],
      async () => true,
    );
    const client = new BufferedTTSClient(provider);
    await client.init();
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(async () => new Response(new ArrayBuffer(8)));
    const ssml =
      '<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en">' +
      '<mark name="0"/>Tom &amp; Jerry ran back to the &lt;old&gt; camp.</speak>';
    for await (const _ of client.speak(ssml, new AbortController().signal, true));
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(init.body).input).toBe('Tom & Jerry ran back to the <old> camp.');
  });

  it('is unavailable without premium', async () => {
    const provider = new OpenAICompatibleSpeechProvider(
      () => [service('a')],
      async () => false,
    );
    const client = new BufferedTTSClient(provider);
    expect(await client.init()).toBe(false);
    expect((await client.getVoices('en'))[0]!.disabled).toBe(true);
  });
});

describe('sentences a custom TTS service refuses', () => {
  beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Reads seven sentences, one status each, and returns the events.
  const read = async (statuses: number[], id = 'a', lang = 'en') => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(Response.json({ voices: VOICES[id] }));
    const provider = new OpenAICompatibleSpeechProvider(
      () => [service(id)],
      async () => true,
    );
    const client = new BufferedTTSClient(provider);
    await client.init();
    for (const status of statuses) {
      const body = status === 200 ? new ArrayBuffer(24000) : 'refused';
      fetchMock.mockImplementationOnce(async () => new Response(body, { status }));
    }
    const marks = [1, 2, 3, 4, 5, 6, 7].map((n) => `<mark name="${n}"/>Sentence ${n}. `);
    const ssml = `<speak xml:lang="${lang}">${marks.join('')}</speak>`;
    const events: TTSMessageEvent[] = [];
    const done = (async () => {
      for await (const e of client.speak(ssml, new AbortController().signal)) events.push(e);
    })();
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    // One context for all clients.
    const context = FakeAudioContext.instances[0]!;
    await context.advanceTo(context.currentTime + 30);
    await done;
    return events;
  };

  it.each([400, 422])('stops when it refuses every sentence with HTTP %i', async (status) => {
    const events = await read(Array(7).fill(status));
    expect(events.at(-1)).toMatchObject({ code: 'error', skipped: true });
    expect(events.at(-1)!.message).toContain(`HTTP ${status}`);
    // The voice list, three sentences passed over and the one that stops.
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['every sentence from the third on', [200, 200, 400, 400, 400, 400], 'HTTP 400'],
    ['to go on without credit', [200, 200, 402], 'HTTP 402'],
  ])('plays what it has before it stops when it refuses %s', async (_, statuses, message) => {
    const events = await read(statuses);
    expect(events.filter(({ code }) => code === 'boundary').map(({ mark }) => mark)).toEqual([
      '1',
      '2',
    ]);
    expect(events.at(-1)!.code).toBe('error');
    expect(events.at(-1)!.message).toContain(message);
  });

  it('reads on past a few', async () => {
    const events = await read([400, 400, 400, 200, 400, 400, 400]);
    expect(events.filter(({ code }) => code === 'boundary').map(({ mark }) => mark)).toEqual(['4']);
    expect(events.at(-1)).toMatchObject({ code: 'end', message: 'Speak finished' });
    expect(events.some(({ skipped }) => skipped)).toBe(false);
  });

  it('reads on past any number in a language it has no voice for', async () => {
    const events = await read([], 'b', 'de');
    expect(events).toHaveLength(8);
    expect(events.at(-1)).toMatchObject({ code: 'end', message: 'Speak finished' });
  });
});
