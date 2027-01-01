import { describe, expect, it, vi } from 'vitest';
import { TTS } from 'foliate-js/tts.js';
import { textWalker } from 'foliate-js/text-walker.js';
import { cutMP3 } from '@/services/tts/mp3';
import {
  joinTexts,
  MAX_PASSAGE_BYTES,
  segmentPassages,
  splitSpeech,
} from '@/services/tts/passages';
import { fakeMP3, fakeSpeech, heldBy } from './tts-fake-mp3';

const TICKS = 10_000_000;

const speechOf = (words: { text: string; start: number; end: number }[], audio: Uint8Array) => ({
  audio: audio.buffer as ArrayBuffer,
  boundaries: words.map(({ text, start, end }) => ({
    text,
    offset: Math.round(start * TICKS),
    duration: Math.round((end - start) * TICKS),
  })),
});

describe('splitSpeech', () => {
  const sentences = ['It rained. ', 'We stayed in, all day. ', 'Then it stopped.'];

  it('gives each sentence its own part of the recording, and the times of its words in it', () => {
    const { words, audio } = fakeSpeech(joinTexts(sentences));
    const pieces = splitSpeech(speechOf(words, audio), sentences)!;

    expect(pieces.map((p) => p.boundaries.map((b) => b.text))).toEqual([
      ['It', 'rained'],
      ['We', 'stayed', 'in', 'all', 'day'],
      ['Then', 'it', 'stopped'],
    ]);
    // Spoken 0-0.95, 1.5-3.95 and 4.5-5.95.
    const held = pieces.map((p) => heldBy(p.audio));
    expect(held[0]![0]).toBe(0);
    expect(held[0]![1]).toBeGreaterThan(0.95);
    expect(held[0]![1]).toBeLessThan(1.5);
    expect(held[1]![0]).toBeGreaterThan(0.95);
    expect(held[1]![0]).toBeLessThan(1.5);
    expect(held[1]![1]).toBeGreaterThan(3.95);
    expect(held[1]![1]).toBeLessThan(4.5);
    expect(held[2]![1]).toBeCloseTo(6.5);
    for (const [i, first] of [
      [0, 0],
      [1, 1.5],
      [2, 4.5],
    ] as const) {
      // A decoder is 1105 samples (46 ms) late with every one of them.
      const heard = held[i]![0] + pieces[i]!.boundaries[0]!.offset / TICKS;
      expect(heard).toBeCloseTo(first + 0.046, 2);
    }
  });

  it('takes the longest pause for the end of a sentence when words are spelled out', () => {
    const { words, audio } = fakeSpeech('In May 1905. 12 men came.');
    for (const word of words) {
      if (word.text === '1905') word.text = 'nineteen oh five';
      if (word.text === '12') word.text = 'twelve';
    }
    const pieces = splitSpeech(speechOf(words, audio), ['In May 1905. ', '12 men came.'])!;
    expect(pieces.map((p) => p.boundaries.map((b) => b.text))).toEqual([
      ['In', 'May', 'nineteen oh five'],
      ['twelve', 'men', 'came'],
    ]);
  });

  it('gives up when the sentences can’t be found in it, or it is no MP3', () => {
    const { words, audio } = fakeSpeech(joinTexts(sentences));
    expect(splitSpeech(speechOf([], audio), sentences)).toBeNull();
    expect(splitSpeech(speechOf(words.slice(0, 2), audio), sentences)).toBeNull();
    expect(splitSpeech(speechOf(words, new Uint8Array(500)), sentences)).toBeNull();
    expect(splitSpeech(speechOf(words, fakeMP3(0)), sentences)).toBeNull();
  });
});

describe('cutMP3', () => {
  const join = (...parts: Uint8Array[]) =>
    new Uint8Array(parts.flatMap((part) => [...part])).buffer;
  const text = (chars: string) => new TextEncoder().encode(chars);

  it('cuts no recording that it can’t read to its end', () => {
    const second = fakeMP3(1);
    expect(cutMP3(join(second, second), [1.5])).toHaveLength(2);
    // A tag at the end holds no sound.
    expect(cutMP3(join(second, second, text('TAG'.padEnd(128))), [1.5])).toHaveLength(2);
    expect(cutMP3(join(second, second, text('TAG'.padEnd(200))), [1.5])).toBeNull();
    // Another file after the first.
    expect(cutMP3(join(second, text('ID3\x04\0\0\0\0\0\0'), second), [1.5])).toBeNull();
    // Broken off.
    expect(cutMP3(second.slice(0, -10).buffer, [0.5])).toBeNull();
  });

  it('cuts no part without sound', () => {
    expect(cutMP3(fakeMP3(1).buffer, [0.5, 0.5])).toBeNull();
    expect(cutMP3(fakeMP3(1).buffer, [1.5])).toBeNull();
  });
});

describe('joinTexts', () => {
  it('spaces apart only the words that would run together', () => {
    expect(joinTexts(['One. ', 'Two.'])).toBe('One. Two.');
    expect(joinTexts(['Line one.', 'Line two.'])).toBe('Line one. Line two.');
    expect(joinTexts(['the ', 'big', 'dog', ', he said'])).toBe('the big dog, he said');
    expect(joinTexts(['下雨了。', '我们没出门。'])).toBe('下雨了。我们没出门。');
  });
});

describe('segmentPassages', () => {
  const marksOf = (body: string) => {
    const doc = new DOMParser().parseFromString(
      `<html lang="en"><body>${body}</body></html>`,
      'text/html',
    );
    const walk: typeof textWalker = (x, segment, filter) =>
      textWalker(x, segmentPassages(segment), filter);
    const tts = new TTS(doc, walk, undefined, () => {}, 'sentence');
    const ssml = tts.start()!;
    const names = [...ssml.matchAll(/<mark name="(\d+)"/g)].map((m) => m[1]!);
    return names.map((name) => [name, tts.setMark(name)!.toString()]);
  };

  it('marks a paragraph once, tags in it and all', () => {
    expect(marksOf('<p>It <em>rained</em>. We stayed in. <b>Then</b> it stopped.</p>')).toEqual([
      ['0', 'It rained. We stayed in. Then it stopped.'],
    ]);
  });

  // It looks at them for what is between two texts, such as a line break.
  it('gives the segmenter the nodes of the text, when it is given them', () => {
    const nodes = [document.createTextNode('It rained.')];
    const segment = vi.fn(() => []);
    expect([...segmentPassages(segment)(['It rained.'], vi.fn(), nodes)]).toEqual([]);
    expect(segment).toHaveBeenCalledWith(['It rained.'], expect.any(Function), nodes);
  });

  it('marks a paragraph longer than a request in parts of whole sentences', () => {
    const sentence = `${'Word '.repeat(119)}end. `;
    const marks = marksOf(`<p>${sentence.repeat(5)}</p>`);
    expect(sentence.length * 2).toBeLessThan(MAX_PASSAGE_BYTES);
    expect(marks.map(([name]) => name)).toEqual(['0', '2', '4']);
    expect(marks.map(([, text]) => text!.trim())).toEqual([
      sentence.repeat(2).trim(),
      sentence.repeat(2).trim(),
      sentence.trim(),
    ]);
  });

  it('counts bytes, so that text in Chinese isn’t three times as long', () => {
    const sentence = `${'雨'.repeat(199)}。`;
    expect(marksOf(`<p lang="zh">${sentence.repeat(5)}</p>`).map(([name]) => name)).toEqual([
      '0',
      '2',
      '4',
    ]);
  });

  it('keeps Translation’s text apart from the book’s', () => {
    const marks = marksOf(
      '<p>It rained. We stayed in. <span class="translation-target">Il a plu. On est restés.</span></p>',
    );
    expect(marks).toEqual([
      ['0', 'It rained. We stayed in. '],
      ['2', 'Il a plu. On est restés.'],
    ]);
  });
});
