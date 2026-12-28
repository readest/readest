// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

import { OpenAICompatibleSpeechProvider } from '@/services/tts/providers/openaiCompatible';
import type { CustomTTSService } from '@/types/customTTS';

const service = (overrides: Partial<CustomTTSService> = {}): CustomTTSService => ({
  id: 'el',
  name: 'ElevenLabs',
  baseUrl: 'https://api.elevenlabs.io/v1',
  apiKey: 'el-key',
  model: 'eleven_multilingual_v2',
  addedAt: 1,
  updatedAt: 1,
  ...overrides,
});

const req = (text: string, lang = 'en') => ({ lang, text, voice: 'el:voice-1', pitch: 1 });

// ElevenLabs' /with-timestamps answer: the whole MP3 in Base64 and the start
// and end of every character of the text, in seconds.
const timed = (characters: string[], starts: number[], ends: number[], audio = [1, 2, 3]) =>
  new Response(
    JSON.stringify({
      audio_base64: btoa(String.fromCharCode(...audio)),
      alignment: {
        characters,
        character_start_times_seconds: starts,
        character_end_times_seconds: ends,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );

// Each character lasts 0.1 s, one after another.
const evenly = (text: string) => {
  const characters = [...text];
  return timed(
    characters,
    characters.map((_, i) => i / 10),
    characters.map((_, i) => (i + 1) / 10),
  );
};

describe('ElevenLabs in Custom TTS', () => {
  let current: CustomTTSService;
  let provider: OpenAICompatibleSpeechProvider;

  beforeEach(() => {
    fetchMock.mockReset();
    localStorage.clear();
    current = service();
    provider = new OpenAICompatibleSpeechProvider(
      () => [current],
      async () => true,
    );
  });

  it('lists the voices of the account, by name, for any language', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        voices: [
          {
            voice_id: 'EXAVITQu4vr4xnSDxMaL',
            name: 'Sarah - Mature, Reassuring, Confident',
            labels: { gender: 'female', language: 'en' },
          },
          { voice_id: 'my-clone', name: 'My Voice', labels: {} },
        ],
      }),
    );
    const voices = await provider.getAllVoices();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.elevenlabs.io/v1/voices');
    expect(init.headers).toEqual({ 'xi-api-key': 'el-key' });
    expect(voices.map((v) => [v.id, v.name, v.lang, v.gender])).toEqual([
      ['el:EXAVITQu4vr4xnSDxMaL', 'Sarah - Mature, Reassuring, Confident', 'mul', 'female'],
      ['el:my-clone', 'My Voice', 'mul', undefined],
    ]);
  });

  it('reads female and male from labels.gender and omits other values', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        voices: [
          { voice_id: 'v1', name: 'Talia', labels: { gender: 'female' } },
          { voice_id: 'v2', name: 'Eldrin', labels: { gender: ' Male ' } },
          { voice_id: 'v3', name: 'Alex', labels: { gender: 'non-binary' } },
          { voice_id: 'v4', name: 'Custom', labels: null },
        ],
      }),
    );
    const voices = await provider.getAllVoices();
    expect(voices.map((v) => [v.id, v.gender])).toEqual([
      ['el:v1', 'female'],
      ['el:v2', 'male'],
      ['el:v3', undefined],
      ['el:v4', undefined],
    ]);
  });

  it('offers ElevenLabs voices, not OpenAI’s names, when the list can’t be read', async () => {
    // A key without access to voices.
    fetchMock.mockResolvedValue(new Response('missing_permissions', { status: 401 }));
    const voices = await provider.getAllVoices();
    expect(voices.map((v) => [v.id, v.name])).toEqual([
      ['el:OZ0L6eISlOejga3XjDFt', 'Talia - Warm Soft Guide'],
      ['el:6WwXjDDEMyNmFG95zycZ', 'Eldrin - Crisp British Baritone'],
      ['el:BFd5oBc2DDna33pSi4Gf', 'Alicia - Polished Global Anchor'],
      ['el:8dEUmyPMdDdK91vboYih', 'Sawyer - Midnight Storyteller'],
    ]);
  });

  it('asks the voice’s timestamped route with the key in xi-api-key', async () => {
    current.baseUrl = 'https://api.elevenlabs.io';
    fetchMock.mockResolvedValue(evenly('Hi.'));
    await provider.synthesize(req('Hi.'), new AbortController().signal);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.elevenlabs.io/v1/text-to-speech/voice-1/with-timestamps');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'xi-api-key': 'el-key' });
    expect(JSON.parse(init.body)).toEqual({ text: 'Hi.', model_id: 'eleven_multilingual_v2' });
  });

  it('decodes the audio and times each word from its characters', async () => {
    fetchMock.mockResolvedValue(evenly('Hello, there captain.'));
    const { audio, boundaries } = await provider.synthesize(
      req('Hello, there captain.'),
      new AbortController().signal,
    );
    expect([...new Uint8Array(audio)]).toEqual([1, 2, 3]);
    expect(boundaries).toEqual([
      { text: 'Hello', offset: 0, duration: 5_000_000 },
      { text: 'there', offset: 7_000_000, duration: 5_000_000 },
      { text: 'captain', offset: 13_000_000, duration: 7_000_000 },
    ]);
  });

  it('spells each word as the book does if ElevenLabs writes an apostrophe straight', async () => {
    fetchMock.mockResolvedValue(evenly("I can't go."));
    const { boundaries } = await provider.synthesize(
      req('I can’t go.'),
      new AbortController().signal,
    );
    expect(boundaries.map((b) => b.text)).toEqual(['I', 'can’t', 'go']);
  });

  it('finds the words of text written without spaces', async () => {
    fetchMock.mockResolvedValue(evenly('你好世界。'));
    const { boundaries } = await provider.synthesize(
      req('你好世界。', 'zh'),
      new AbortController().signal,
    );
    expect(boundaries.map((b) => [b.text, b.offset, b.duration])).toEqual([
      ['你好', 0, 2_000_000],
      ['世界', 2_000_000, 2_000_000],
    ]);
  });

  it('reads the text in square or angle brackets instead of taking it as an audio tag', async () => {
    fetchMock.mockResolvedValue(evenly('He saluted  the captain  and left  quietly  (at once).'));
    await provider.synthesize(
      req('He saluted [the captain] and left <quietly> (at once).'),
      new AbortController().signal,
    );
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).text).toBe(
      'He saluted  the captain  and left  quietly  (at once).',
    );
  });

  it('fails an answer that carried no audio', async () => {
    fetchMock.mockResolvedValue(timed([], [], [], []));
    await expect(provider.synthesize(req('Hi.'), new AbortController().signal)).rejects.toThrow(
      'no audio',
    );
  });
});
