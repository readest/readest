// @vitest-environment node
import { getEventListeners } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

import { OpenAICompatibleSpeechProvider } from '@/services/tts/providers/openaiCompatible';
import type { SpeechSynthesisResult } from '@/services/tts/providers/types';
import type { CustomTTSService } from '@/types/customTTS';
import { fakeSpeech, heldBy } from './tts-fake-mp3';

// #10196: a custom service sent a paragraph per request. Here the services that
// time the words of what they say, so that each sentence keeps its own audio.

const SERVICES: Record<string, CustomTTSService> = {
  'Fish Audio': {
    id: 'svc',
    name: 'Fish Audio',
    baseUrl: 'https://api.fish.audio/compat/v1',
    model: 'fish-audio/s2.1-pro',
    addedAt: 1,
    updatedAt: 1,
  },
  ElevenLabs: {
    id: 'svc',
    name: 'ElevenLabs',
    baseUrl: 'https://api.elevenlabs.io/v1',
    model: 'eleven_multilingual_v2',
    addedAt: 1,
    updatedAt: 1,
  },
  OpenAI: {
    id: 'svc',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-tts',
    addedAt: 1,
    updatedAt: 1,
  },
};

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

// Each service's answer to a text, its words timed the way it times them.
const answer = (service: CustomTTSService, text: string, timed = true) => {
  const { audio, words } = fakeSpeech(text);
  if (service.name === 'Fish Audio') {
    const event = { audio_base64: base64(audio), ...(timed && { alignment: { segments: words } }) };
    return new Response(`data: ${JSON.stringify(event)}\n\n`);
  }
  const starts: number[] = [];
  const ends: number[] = [];
  let from = 0;
  let last = 0;
  for (const word of words) {
    const at = text.indexOf(word.text, from);
    for (let i = from; i < at; i++) starts[i] = ends[i] = last;
    for (let i = at; i < at + word.text.length; i++) [starts[i], ends[i]] = [word.start, word.end];
    from = at + word.text.length;
    last = word.end;
  }
  for (let i = from; i < text.length; i++) starts[i] = ends[i] = last;
  const alignment = {
    characters: [...text],
    character_start_times_seconds: starts,
    character_end_times_seconds: ends,
  };
  return Response.json({ audio_base64: base64(audio), alignment: timed ? alignment : null });
};

const PARAGRAPH = ['It rained. ', '“We stay in,” she said. ', 'Then it stopped.'];
const requested = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).text);
const wordsOf = ({ boundaries }: SpeechSynthesisResult) => boundaries.map((b) => b.text);

describe.each(['Fish Audio', 'ElevenLabs'])('a paragraph per request to %s', (name) => {
  let service: CustomTTSService;
  let provider: OpenAICompatibleSpeechProvider;
  // Another one for each test: what is known of a voice outlives a provider.
  let voice = 0;

  const newProvider = () =>
    new OpenAICompatibleSpeechProvider(
      () => [service],
      async () => true,
    );
  const ask = (text: string, passage = PARAGRAPH, signal = new AbortController().signal) =>
    provider.synthesize({ lang: 'en', text, voice: `svc:v${voice}`, pitch: 1, passage }, signal);

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) =>
      answer(service, JSON.parse(init.body).text),
    );
    service = { ...SERVICES[name]!, requestText: 'paragraph' };
    provider = newProvider();
    voice++;
  });

  it('sends its sentences together and gives each its own audio and words', async () => {
    const [first, second, third] = await Promise.all(PARAGRAPH.map((text) => ask(text)));

    expect(requested()).toEqual([PARAGRAPH.join('')]);
    expect(wordsOf(first!)).toEqual(['It', 'rained']);
    expect(wordsOf(second!)).toEqual(['We', 'stay', 'in', 'she', 'said']);
    expect(wordsOf(third!)).toEqual(['Then', 'it', 'stopped']);
    // The third is spoken from 4.5 s on.
    const [from, to] = heldBy(third!.audio);
    expect(from).toBeGreaterThan(3.95);
    expect(from).toBeLessThan(4.5);
    expect(to).toBeCloseTo(6.5);
  });

  it('asks for a sentence alone when the service refuses the paragraph', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('too long', { status: 400 }));
    expect(wordsOf(await ask(PARAGRAPH[0]!))).toEqual(['It', 'rained']);
    expect(wordsOf(await ask(PARAGRAPH[2]!))).toEqual(['Then', 'it', 'stopped']);
    expect(requested()).toEqual([PARAGRAPH.join(''), PARAGRAPH[0], PARAGRAPH[2]]);
  });

  it('goes back to sentences when the service sends no times', async () => {
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) =>
      answer(service, JSON.parse(init.body).text, false),
    );
    for (const n of [1, 2, 3]) {
      const passage = [`Part ${n}. `, 'It rained.'];
      expect(heldBy((await ask(passage[0]!, passage)).audio)[1]).toBeCloseTo(1.5, 1);
    }
    // The third paragraph isn't asked for twice.
    expect(requested()).toEqual([
      'Part 1. It rained.',
      'Part 1. ',
      'Part 2. It rained.',
      'Part 2. ',
      'Part 3. ',
    ]);

    // Nor is one of the next book, which has a provider of its own.
    provider = newProvider();
    fetchMock.mockClear();
    await ask('Part 4. ', ['Part 4. ', 'It rained.']);
    expect(requested()).toEqual(['Part 4. ']);
  });

  it('leaves nothing on the signal, which the preloads share', async () => {
    const { signal } = new AbortController();
    for (const text of PARAGRAPH) await ask(text, PARAGRAPH, signal);
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  });

  it('asks for the paragraph again after a failure', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('busy', { status: 503 }));
    await expect(ask(PARAGRAPH[0]!)).rejects.toThrow('503');
    expect(wordsOf(await ask(PARAGRAPH[0]!))).toEqual(['It', 'rained']);
    expect(requested()).toEqual([PARAGRAPH.join(''), PARAGRAPH.join('')]);
  });

  it('serves the next sentence from a request that a skip left behind', async () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
      await arrived;
      return answer(service, JSON.parse(init.body).text);
    });
    const skipped = new AbortController();
    const first = ask(PARAGRAPH[0]!, PARAGRAPH, skipped.signal);
    skipped.abort();
    await expect(first).rejects.toThrow('Aborted');
    // Read on from the second sentence.
    const second = ask(PARAGRAPH[1]!, PARAGRAPH.slice(1));
    arrive();
    expect(wordsOf(await second)).toEqual(['We', 'stay', 'in', 'she', 'said']);
    expect(requested()).toEqual([PARAGRAPH.join('')]);
  });
});

describe('a paragraph that a service without word times refuses', () => {
  const SAMPLES_AT = 44;
  // Ten samples a character, each with the character's code.
  const wav = (text: string) => {
    const bytes = new Uint8Array(SAMPLES_AT + text.length * 10);
    const view = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode('RIFF\0\0\0\0WAVEfmt \x10'));
    bytes.set(new TextEncoder().encode('data'), 36);
    view.setUint32(4, bytes.length - 8, true);
    view.setUint32(40, bytes.length - SAMPLES_AT, true);
    [...text].forEach((c, i) => {
      bytes.fill(c.charCodeAt(0), SAMPLES_AT + i * 10, SAMPLES_AT + i * 10 + 10);
    });
    return bytes;
  };
  const inputs = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).input);
  const ask = (text: string) =>
    new OpenAICompatibleSpeechProvider(
      () => [{ ...SERVICES['OpenAI']!, requestText: 'paragraph' }],
      async () => true,
    ).synthesize({ lang: 'en', text, voice: 'svc:v', pitch: 1 }, new AbortController().signal);
  // Groq's Orpheus takes 200 characters; this one takes 25.
  const answerWith = (audio: (text: string) => Uint8Array<ArrayBuffer>) => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
      const { input } = JSON.parse(init.body);
      return input.length > 25
        ? new Response('too long', { status: 400 })
        : new Response(audio(input));
    });
  };

  it('is read from its sentences, as one MP3', async () => {
    answerWith((text) => fakeSpeech(text).audio);
    const { audio } = await ask(PARAGRAPH.join(''));
    expect(inputs()).toEqual([PARAGRAPH.join(''), ...PARAGRAPH]);
    const pieces = PARAGRAPH.map((text) => fakeSpeech(text).audio);
    expect(new Uint8Array(audio)).toEqual(new Uint8Array(pieces.flatMap((piece) => [...piece])));
  });

  it('is read from its sentences, as one WAV', async () => {
    answerWith(wav);
    const { audio } = await ask(PARAGRAPH.join(''));
    expect(new Uint8Array(audio)).toEqual(wav(PARAGRAPH.join('')));
  });

  it('is read without a sentence that is refused as well', async () => {
    answerWith(wav);
    const { audio } = await ask('It rained. This one is longer than it takes. Then it stopped.');
    expect(new Uint8Array(audio)).toEqual(wav('It rained. Then it stopped.'));
  });

  it('fails when every sentence of it is refused', async () => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('no such voice', { status: 400 }));
    await expect(ask(PARAGRAPH.join(''))).rejects.toThrow('no such voice');
  });
});

describe('how much text a custom service is sent', () => {
  const voice = 'svc:v';
  const setUp = (name: string, requestText?: CustomTTSService['requestText']) =>
    new OpenAICompatibleSpeechProvider(
      () => [{ ...SERVICES[name]!, ...(requestText && { requestText }) }],
      async () => true,
    );

  it.each([
    ['Fish Audio', 'timed'],
    ['ElevenLabs', 'timed'],
    ['OpenAI', 'whole'],
  ])('is a sentence for %s until its service is set to a paragraph', (name, kind) => {
    expect(setUp(name).paragraphRequests(voice)).toBeUndefined();
    expect(setUp(name, 'sentence').paragraphRequests(voice)).toBeUndefined();
    expect(setUp(name, 'paragraph').paragraphRequests(voice)).toBe(kind);
  });

  it.each(Object.keys(SERVICES))('keeps the audio of both apart for %s', (name) => {
    const req = { lang: 'en', text: 'It rained.', voice, pitch: 1 };
    const { baseUrl, model } = SERVICES[name]!;
    // What every sentence cached so far is stored under.
    const asEver = JSON.stringify([baseUrl, model, null]);
    expect(setUp(name).cacheScope(req)).toBe(asEver);
    expect(setUp(name, 'sentence').cacheScope(req)).toBe(asEver);
    const inParagraph = name === 'OpenAI' ? req : { ...req, passage: [req.text] };
    expect(setUp(name, 'paragraph').cacheScope(inParagraph)).not.toBe(asEver);
  });
});
