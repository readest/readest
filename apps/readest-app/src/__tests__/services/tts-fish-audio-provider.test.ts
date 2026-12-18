import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

import { OpenAICompatibleSpeechProvider } from '@/services/tts/providers/openaiCompatible';
import type { CustomTTSService } from '@/types/customTTS';

const service = (overrides: Partial<CustomTTSService> = {}): CustomTTSService => ({
  id: 'fish',
  name: 'Fish Audio',
  baseUrl: 'https://api.fish.audio/compat/v1',
  apiKey: 'fish-key',
  model: 'fish-audio/s2.1-pro',
  addedAt: 1,
  updatedAt: 1,
  ...overrides,
});

const req = (voice: string, text = 'Hello there, captain.') => ({
  lang: 'en',
  text,
  voice: `fish:${voice}`,
  pitch: 1,
});

const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));

// Fish's /v1/tts/stream/with-timestamp answer: one SSE `data:` line per event.
const sse = (events: object[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });

describe('Fish Audio in Custom TTS', () => {
  let current: CustomTTSService;
  let provider: OpenAICompatibleSpeechProvider;

  beforeEach(() => {
    fetchMock.mockReset();
    current = service();
    provider = new OpenAICompatibleSpeechProvider(
      () => [current],
      async () => true,
    );
  });

  it("offers Fish's own voices, not OpenAI's names, when none are typed", async () => {
    const voices = await provider.getAllVoices();
    expect(voices.map((v) => [v.id, v.name, v.lang])).toEqual([
      ['fish:933563129e564b19a115bedd57b7406a', 'Sarah', 'mul'],
      ['fish:bf322df2096a46f18c579d0baa36f41d', 'Adrian', 'mul'],
      ['fish:536d3a5e000945adb7038665781a4aca', 'Ethan', 'mul'],
      ['fish:b347db033a6549378b48d00acb0d06cd', 'Selene', 'mul'],
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the voices typed for the service', async () => {
    current.voices = 'abc123, def456';
    const voices = await provider.getAllVoices();
    expect(voices.map((v) => v.id)).toEqual(['fish:abc123', 'fish:def456']);
  });

  it('asks the timestamped route, whatever path the base URL carries', async () => {
    fetchMock.mockResolvedValue(sse([{ audio_base64: b64([1]), chunk_seq: 0 }]));
    await provider.synthesize(req('voice-1'), new AbortController().signal);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.fish.audio/v1/tts/stream/with-timestamp');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer fish-key',
      model: 's2.1-pro',
    });
    expect(JSON.parse(init.body)).toEqual({
      text: 'Hello there, captain.',
      reference_id: 'voice-1',
      format: 'mp3',
    });
  });

  it('joins the audio chunks and times each word from the start of the clip', async () => {
    fetchMock.mockResolvedValue(
      sse([
        { audio_base64: b64([1, 2]), chunk_seq: 0, chunk_audio_offset_sec: 0, alignment: null },
        {
          audio_base64: b64([3]),
          chunk_seq: 0,
          chunk_audio_offset_sec: 0,
          alignment: { segments: [{ text: 'Hello', start: 0, end: 0.4 }] },
        },
        {
          // A later snapshot of the same text chunk replaces the earlier one.
          audio_base64: b64([4]),
          chunk_seq: 0,
          chunk_audio_offset_sec: 0,
          alignment: {
            segments: [
              { text: 'Hello', start: 0.05, end: 0.4 },
              { text: 'there', start: 0.4, end: 0.7 },
            ],
          },
        },
        {
          audio_base64: b64([5, 6]),
          chunk_seq: 1,
          chunk_audio_offset_sec: 1.5,
          alignment: { segments: [{ text: 'captain', start: 0.1, end: 0.6 }] },
        },
      ]),
    );
    const { audio, boundaries } = await provider.synthesize(
      req('voice-1'),
      new AbortController().signal,
    );
    expect([...new Uint8Array(audio)]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(boundaries).toEqual([
      { text: 'Hello', offset: 500_000, duration: 3_500_000 },
      { text: 'there', offset: 4_000_000, duration: 3_000_000 },
      { text: 'captain', offset: 16_000_000, duration: 5_000_000 },
    ]);
  });

  it("times a word with the book's curly apostrophe, which Fish writes straight", async () => {
    fetchMock.mockResolvedValue(
      sse([
        {
          audio_base64: b64([1]),
          chunk_seq: 0,
          alignment: {
            segments: [
              { text: 'I', start: 0, end: 0.1 },
              { text: "can't", start: 0.1, end: 0.4 },
              { text: 'say', start: 0.4, end: 0.6 },
              { text: "Anne's", start: 0.6, end: 1 },
              { text: 'name', start: 1, end: 1.3 },
            ],
          },
        },
      ]),
    );
    const { boundaries } = await provider.synthesize(
      req('voice-1', 'I can’t say Anne’s name.'),
      new AbortController().signal,
    );
    expect(boundaries.map((b) => b.text)).toEqual(['I', 'can’t', 'say', 'Anne’s', 'name']);
  });

  it('reads the text in square or angle brackets instead of taking it as a voice direction', async () => {
    fetchMock.mockResolvedValue(sse([{ audio_base64: b64([1]), chunk_seq: 0 }]));
    await provider.synthesize(
      req(
        'voice-1',
        'He saluted [the captain], read<out>his <x-ray></b><br />and left <very quietly>.',
      ),
      new AbortController().signal,
    );
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).text).toBe(
      'He saluted  the captain , read out his  x-ray  /b  br / and left  very quietly .',
    );
  });

  it.each([
    'He wrote 3 < 5 and 7 > 2.',
    'If x<y, z>w.',
    'If x<y+z>w, stop.',
    'If x<y-z>w, stop.',
    'If x<y-10>w, stop.',
    'if (a<b&&c>d) return;',
    'if a<b or(c>d): stop()',
    'Visit <https://example.com/docs/> first.',
    'If α <β, then γ> δ.',
    'If cost <price and gain>loss, sell.',
  ])('leaves a comparison or a web address as it is: %s', async (text) => {
    fetchMock.mockResolvedValue(sse([{ audio_base64: b64([1]), chunk_seq: 0 }]));
    await provider.synthesize(req('voice-1', text), new AbortController().signal);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).text).toBe(text);
  });

  it('fails a stream that carried no audio', async () => {
    fetchMock.mockResolvedValue(sse([]));
    await expect(provider.synthesize(req('voice-1'), new AbortController().signal)).rejects.toThrow(
      'no audio',
    );
  });

  it('leaves a service elsewhere with a Fish model on the OpenAI route', async () => {
    current.baseUrl = 'https://proxy.example.com/v1';
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 }));
    await provider.synthesize(req('voice-1'), new AbortController().signal);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://proxy.example.com/v1/audio/speech');
  });
});
