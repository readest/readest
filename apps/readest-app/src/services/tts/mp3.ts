// Cuts an MP3 at its frames, without decoding it.

// Layer III bit rates (kbit/s) by the header's index: MPEG-1, then MPEG-2 and 2.5.
const BIT_RATES = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
const SAMPLE_RATES = [44100, 48000, 32000];
// By the header's version bits. 1 is reserved.
const RATE_DIVISORS = [4, 0, 2, 1];
// How late an encoder and a decoder make the sound together, in samples.
const CODEC_DELAY = 1105;
// The most of the frames before it that a frame's audio can be stored in.
const BIT_RESERVOIR_BYTES = 511;

interface Frame {
  at: number;
  length: number;
  samples: number;
  sampleRate: number;
}

const frameAt = (bytes: Uint8Array, at: number): Frame | null => {
  if (at + 4 > bytes.length || bytes[at] !== 0xff) return null;
  const [, b1, b2] = bytes.subarray(at, at + 3) as unknown as [number, number, number];
  const divisor = RATE_DIVISORS[(b1 >> 3) & 3]!;
  const isLayer3 = (b1 & 0xe6) === 0xe2;
  const bitRate = BIT_RATES[divisor === 1 ? 0 : 1]![b2 >> 4];
  const baseRate = SAMPLE_RATES[(b2 >> 2) & 3];
  if (!isLayer3 || !divisor || !bitRate || !baseRate) return null;
  const sampleRate = baseRate / divisor;
  const samples = divisor === 1 ? 1152 : 576;
  const length = Math.floor((samples * bitRate * 125) / sampleRate) + ((b2 >> 1) & 1);
  return at + length > bytes.length ? null : { at, length, samples, sampleRate };
};

// The audio frames, or none for anything but an MP3 that is whole.
const readFrames = (bytes: Uint8Array): Frame[] => {
  let at = 0;
  if (String.fromCharCode(...bytes.subarray(0, 3)) === 'ID3' && bytes.length > 10) {
    at = 10 + bytes.subarray(6, 10).reduce((size, b) => (size << 7) | b, 0);
  }
  const frames: Frame[] = [];
  for (let frame = frameAt(bytes, at); frame; frame = frameAt(bytes, at)) {
    frames.push(frame);
    at += frame.length;
  }
  // What follows them can only be a tag, which has 128 bytes.
  const tag = String.fromCharCode(...bytes.subarray(at, at + 3));
  if (at < bytes.length && (tag !== 'TAG' || at + 128 !== bytes.length)) return [];
  // The first can be a header for the whole file (Xing or Info): no sound.
  const [first] = frames;
  const head = first && new TextDecoder('latin1').decode(bytes.subarray(first.at, first.at + 40));
  return head && /Xing|Info/.test(head) ? frames.slice(1) : frames;
};

// An MP3 without its tags and header, so that another can follow it.
export const mp3Sound = (audio: ArrayBuffer): ArrayBuffer | null => {
  const frames = readFrames(new Uint8Array(audio));
  const last = frames.at(-1);
  return last ? audio.slice(frames[0]!.at, last.at + last.length) : null;
};

// The recording cut at `times` (seconds, ascending) into one more piece than
// there are times, each with where its first sample is in the recording's
// time. Null when it isn't an MP3, or a piece would have no sound. A frame
// can't be decoded without the ones before it, so a piece starts a few frames
// early: cut in a pause.
export const cutMP3 = (
  audio: ArrayBuffer,
  times: number[],
): { audio: ArrayBuffer; startSec: number }[] | null => {
  const bytes = new Uint8Array(audio);
  const frames = readFrames(bytes);
  if (frames.length === 0) return null;
  const { samples, sampleRate } = frames[0]!;
  const frameOf = (seconds: number) =>
    Math.min(Math.floor((seconds * sampleRate + CODEC_DELAY) / samples), frames.length);
  const cuts = [0, ...times.map(frameOf), frames.length];
  if (cuts.some((cut, i) => i > 0 && cut <= cuts[i - 1]!)) return null;
  return cuts.slice(0, -1).map((cut, i) => {
    let first = cut;
    if (first > 0) {
      const reach = frames[cut]!.at - BIT_RESERVOIR_BYTES;
      while (first > 0 && frames[first - 1]!.at + frames[first - 1]!.length > reach) first--;
      first = Math.max(first - 1, 0);
    }
    const last = frames[cuts[i + 1]! - 1]!;
    return {
      audio: audio.slice(frames[first]!.at, last.at + last.length),
      startSec: (first * samples - CODEC_DELAY) / sampleRate,
    };
  });
};
