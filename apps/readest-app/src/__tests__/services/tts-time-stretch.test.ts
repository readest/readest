// @vitest-environment node
import { describe, expect, test } from 'vitest';

import { timeStretch } from '@/services/tts/timeStretch';

const SR = 24000;

const makeSpeechLike = (seconds: number) => {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    // Multi-sine with slow amplitude modulation, roughly speech-shaped.
    const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t);
    out[i] =
      env *
      (0.3 * Math.sin(2 * Math.PI * 220 * t) +
        0.2 * Math.sin(2 * Math.PI * 470 * t) +
        0.1 * Math.sin(2 * Math.PI * 910 * t));
  }
  return out;
};

const makeSine = (seconds: number, freq: number) => {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / SR);
  }
  return out;
};

// A vowel-like tone (130 Hz, 20 harmonics) with a 20 ms noise burst at
// `burstAtSec`, like a "t" or "k" release. burstMs 0 gives the vowel alone.
const makeVowelWithBurst = (burstAtSec: number, burstMs: number) => {
  const out = new Float32Array(SR);
  for (let i = 0; i < out.length; i++) {
    const phase = (2 * Math.PI * 130 * i) / SR;
    let v = 0;
    for (let k = 1; k <= 20; k++) v += Math.sin(k * phase) / k;
    out[i] = 0.05 * v;
  }
  let seed = 7;
  const start = Math.round(burstAtSec * SR);
  const length = Math.round((burstMs / 1000) * SR);
  for (let i = 0; i < length; i++) {
    seed = (seed * 16807) % 2147483647;
    const noise = (seed / 2147483647) * 2 - 1;
    out[start + i]! += 0.6 * noise * Math.sin((Math.PI * i) / length);
  }
  return out;
};

const energy = (samples: Float32Array, from: number, to: number) => {
  let sum = 0;
  for (let i = Math.max(0, from); i < Math.min(samples.length, to); i++) sum += samples[i]! ** 2;
  return sum;
};

const zeroCrossingsPerSec = (samples: Float32Array) => {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1]! <= 0 !== samples[i]! <= 0) crossings++;
  }
  return crossings / (samples.length / SR);
};

describe('timeStretch', () => {
  test('tempo 1.5 shortens output to ~1/1.5 of input length', () => {
    const input = makeSpeechLike(3);
    const output = timeStretch(input, SR, 1.5);
    const ratio = output.length / input.length;
    expect(ratio).toBeGreaterThan((1 / 1.5) * 0.95);
    expect(ratio).toBeLessThan((1 / 1.5) * 1.05);
  });

  test('tempo 0.75 lengthens output to ~1/0.75 of input length', () => {
    const input = makeSpeechLike(3);
    const output = timeStretch(input, SR, 0.75);
    const ratio = output.length / input.length;
    expect(ratio).toBeGreaterThan((1 / 0.75) * 0.95);
    expect(ratio).toBeLessThan((1 / 0.75) * 1.05);
  });

  test('preserves pitch: zero-crossing rate unchanged at tempo 1.5', () => {
    const input = makeSine(1, 440);
    const output = timeStretch(input, SR, 1.5);
    const inputZps = zeroCrossingsPerSec(input); // ~880
    const outputZps = zeroCrossingsPerSec(output);
    // A resampler would land near 1320; the stretch must stay near the input rate.
    expect(outputZps).toBeGreaterThan(inputZps * 0.97);
    expect(outputZps).toBeLessThan(inputZps * 1.03);
  });

  test.each([1.5, 2, 3])('keeps a short consonant burst at tempo %s wherever it falls', (tempo) => {
    // Splicing fixed frames drops whole stretches of input at speed-up, so a
    // consonant that falls in one vanishes. 20 offsets cover the splice cycle.
    const vowel = makeVowelWithBurst(0.3, 0);
    for (let k = 0; k < 20; k++) {
      const at = 0.3 + k * 0.0074;
      const input = makeVowelWithBurst(at, 20);
      const burstEnergy = energy(input, 0, input.length) - energy(vowel, 0, vowel.length);
      const output = timeStretch(input, SR, tempo);
      const vowelOutput = timeStretch(vowel, SR, tempo);
      // The burst lands near at / tempo; the vowel alone fills that window too.
      const center = Math.round((at * SR) / tempo);
      const half = Math.round(0.04 * SR);
      const kept =
        (energy(output, center - half, center + half) -
          energy(vowelOutput, center - half, center + half)) /
        burstEnergy;
      expect(kept, `burst at ${at.toFixed(4)}s`).toBeGreaterThan(0.1);
    }
  });

  test('tempo 1 returns an equal-length copy, not the same reference', () => {
    const input = makeSpeechLike(1);
    const output = timeStretch(input, SR, 1);
    expect(output).not.toBe(input);
    expect(output.length).toBe(input.length);
    expect(output[1234]).toBe(input[1234]);
  });

  test('all-zero input produces finite output (zero-energy correlation guard)', () => {
    const input = new Float32Array(SR); // 1s of digital silence
    const output = timeStretch(input, SR, 1.5);
    expect(output.length).toBeGreaterThan(0);
    expect(output.every((s) => Number.isFinite(s))).toBe(true);
  });

  test('slow tempo 0.2 produces ~5x length with finite samples', () => {
    const input = makeSpeechLike(1);
    const output = timeStretch(input, SR, 0.2);
    const ratio = output.length / input.length;
    expect(ratio).toBeGreaterThan(5 * 0.95);
    expect(ratio).toBeLessThan(5 * 1.05);
    expect(output.every((s) => Number.isFinite(s))).toBe(true);
  });

  test('very short input is returned as a copy (below two of the longest pitch periods)', () => {
    const input = makeSine(0.02, 440); // 20ms < 2 x (1/65 Hz) ≈ 31ms
    const output = timeStretch(input, SR, 2);
    expect(output.length).toBe(input.length);
  });

  test('does not mutate its input (input may be a subarray view)', () => {
    const input = makeSpeechLike(1);
    const snapshot = input.slice();
    timeStretch(input, SR, 1.5);
    expect(input).toEqual(snapshot);
  });
});
