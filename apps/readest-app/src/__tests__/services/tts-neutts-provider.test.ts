// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({
  status: { supported: true, installed: true, size: 90 },
  // Sentences being read, each waiting to be finished by the test.
  reading: [] as { text: string; voice: string; finish: (response: ArrayBuffer) => void }[],
  calls: [] as string[],
}));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {},
  invoke: async (command: string, args?: { text: string; voice: string }) => {
    engine.calls.push(command);
    if (command === 'neutts_status') return engine.status;
    if (command !== 'neutts_synthesize') return undefined;
    return new Promise((finish) => engine.reading.push({ ...args!, finish }));
  },
}));

// Enter the BufferedTTSClient <-> constants import cycle where the app does.
import '@/services/environment';
import { BufferedTTSClient } from '@/services/tts/BufferedTTSClient';
import { createNeuTTSReadingProvider, NeuTTSProvider } from '@/services/tts/providers/neutts';
import { SpeechSynthesisPermanentError } from '@/services/tts/providers/types';

// What the neutts_synthesize command sends: the words, then the audio.
const response = (words: object[], audio: number[]) => {
  const json = new TextEncoder().encode(JSON.stringify(words));
  const bytes = new Uint8Array(4 + json.length + audio.length);
  new DataView(bytes.buffer).setUint32(0, json.length, true);
  bytes.set(json, 4);
  bytes.set(audio, 4 + json.length);
  return bytes.buffer;
};
const request = (text: string, voice = 'neutts:amelia') => ({
  lang: 'en-US',
  text,
  voice,
  pitch: 1,
});
const signal = () => new AbortController().signal;
const settle = () => new Promise((resolve) => setTimeout(resolve));
const nowReading = () => engine.reading.map(({ text }) => text);

const provider = new NeuTTSProvider();

beforeEach(() => {
  engine.status = { supported: true, installed: true, size: 90 };
  engine.reading = [];
  engine.calls = [];
});

describe('NeuTTSProvider', () => {
  it('offers its voices only once they are downloaded', async () => {
    engine.status.installed = false;
    expect(await provider.getAllVoices()).toEqual([]);
    engine.status.installed = true;
    const voices = await provider.getAllVoices();
    expect(voices.find((v) => v.id === 'neutts:amelia')).toMatchObject({
      name: 'Amelia',
      lang: 'en',
      gender: 'female',
    });
    expect(voices.find((v) => v.id === 'neutts:feng')).toMatchObject({
      name: 'Feng',
      lang: 'zh-CN',
      gender: 'male',
    });
    // Its Japanese voices need a dictionary that isn't in the download.
    expect(new Set(voices.map((v) => v.lang.split('-')[0]))).toEqual(
      new Set(['en', 'de', 'es', 'fr', 'it', 'ko', 'pt', 'zh']),
    );
  });

  it("returns the audio with the book's own words in time", async () => {
    const speech = provider.synthesize(request('In 1984…'), signal());
    await settle();
    expect(engine.reading[0]).toMatchObject({ text: 'In 1984…', voice: 'amelia' });
    engine.reading[0]!.finish(
      response(
        [
          { text: 'In', start: 0, end: 0.5 },
          { text: 'nineteen', start: 0.5, end: 1 },
          { text: 'eighty', start: 1, end: 1.5 },
          { text: 'four.', start: 1.5, end: 2 },
        ],
        [82, 73, 70, 70],
      ),
    );
    const { audio, boundaries } = await speech;
    expect([...new Uint8Array(audio)]).toEqual([82, 73, 70, 70]);
    expect(boundaries).toEqual([
      { text: 'In', offset: 0, duration: 5_000_000 },
      { text: '1984', offset: 5_000_000, duration: 15_000_000 },
    ]);
  });

  it('skips a sentence with nothing to read, or in a language it has no voice for', async () => {
    const stars = provider.synthesize(request('* * *'), signal());
    await settle();
    engine.reading[0]!.finish(new ArrayBuffer(0));
    await expect(stars).rejects.toBeInstanceOf(SpeechSynthesisPermanentError);
    await expect(provider.synthesize(request('Привет', ''), signal())).rejects.toBeInstanceOf(
      SpeechSynthesisPermanentError,
    );
    expect(engine.reading).toHaveLength(1);
  });

  it('reads what is listened to before what is fetched ahead, one at a time', async () => {
    const background = { background: true };
    const speeches = [
      provider.synthesize(request('ahead 1'), signal(), background),
      provider.synthesize(request('ahead 2'), signal(), background),
      provider.synthesize(request('now'), signal()),
    ];
    for (const count of [1, 2, 3]) {
      await settle();
      expect(engine.reading).toHaveLength(count);
      engine.reading.at(-1)!.finish(response([], [1]));
    }
    await Promise.all(speeches);
    expect(nowReading()).toEqual(['ahead 1', 'now', 'ahead 2']);
  });

  // Asked for again after it joined the queue, or right away. The cache takes
  // both for one sentence, whatever the space between their words.
  it.each([
    true,
    false,
  ])('moves a sentence fetched ahead to the front once it is listened to (%s)', async (queued) => {
    const reading = createNeuTTSReadingProvider();
    const background = { background: true };
    const speeches = [
      reading.synthesize(request('ahead 1'), signal(), background),
      reading.synthesize(request('ahead 2'), signal(), background),
      reading.synthesize(request('ahead 3'), signal(), background),
    ];
    if (queued) await settle();
    speeches.push(reading.synthesize(request('ahead  3'), signal()));
    for (const _ of [1, 2, 3]) {
      await settle();
      engine.reading.at(-1)!.finish(response([], [1]));
    }
    await Promise.all(speeches);
    expect(nowReading()).toEqual(['ahead 1', 'ahead 3', 'ahead 2']);
  });

  it('never reads a sentence given up while it waited', async () => {
    const seek = new AbortController();
    const first = provider.synthesize(request('first'), signal());
    const dropped = provider.synthesize(request('dropped'), seek.signal);
    const next = provider.synthesize(request('next'), signal());
    await settle();
    seek.abort();
    engine.reading[0]!.finish(response([], [1]));
    await first;
    await expect(dropped).rejects.toThrow();
    await settle();
    expect(nowReading()).toEqual(['first', 'next']);
    engine.reading[1]!.finish(response([], [1]));
    await next;
  });

  it('frees the model when Read Aloud ends', async () => {
    await provider.shutdown();
    expect(engine.calls).toEqual(['neutts_unload']);
  });

  // Read ahead by the client, a sentence must not hold up the one being read.
  it('is told which sentences are read ahead', async () => {
    const synthesize = vi.fn(async () => ({ audio: new ArrayBuffer(0), boundaries: [] }));
    const client = new BufferedTTSClient({
      id: 'neutts',
      label: 'NeuTTS',
      init: async () => true,
      getAllVoices: async () => [{ id: 'neutts:amelia', name: 'Amelia', lang: 'en' }],
      synthesize,
    });
    await client.init();
    const ssml =
      '<speak xml:lang="en"><mark name="0"/>One.<mark name="1"/>Two.<mark name="2"/>Three.</speak>';
    for await (const _event of client.speak(ssml, signal(), true));
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(3));
    for (const call of synthesize.mock.calls as unknown[][]) {
      expect(call[2]).toEqual({ background: true });
    }
  });
});
