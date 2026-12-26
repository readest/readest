// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readContainerDuration } from '@/utils/containerDuration';

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const be = (value: number, size: number) =>
  Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** (size - 1 - i)) % 256);
const le = (value: number, size: number) => be(value, size).reverse();
const zeros = (size: number) => new Array<number>(size).fill(0);

/** Serves `file` by range, like a catalog that supports it, and logs each read. */
const serve = (file: number[], total = file.length) => {
  const bytes = new Uint8Array(file);
  const reads: [number, number][] = [];
  const read = async (start: number, length: number) => {
    reads.push([start, length]);
    return start < bytes.length ? { bytes: bytes.slice(start, start + length), total } : null;
  };
  return { reads, duration: async () => readContainerDuration((await read(0, 16384))!, read) };
};

const box = (type: string, body: number[]) => [...be(body.length + 8, 4), ...ascii(type), ...body];
const ftyp = box('ftyp', [...ascii('M4B '), ...zeros(4)]);
const mvhd = (timescale: number, duration: number[]) =>
  box('mvhd', [...zeros(12), ...be(timescale, 4), ...duration, ...zeros(80)]);
const mvhd64 = (timescale: number, duration: number[]) =>
  box('mvhd', [1, ...zeros(3), ...zeros(16), ...be(timescale, 4), ...duration, ...zeros(80)]);

describe('readContainerDuration for M4B and M4A', () => {
  it('reads the movie header at the front of the file', async () => {
    const file = serve([...ftyp, ...box('moov', mvhd(1000, be(225_500, 4))), ...zeros(40_000)]);
    expect(await file.duration()).toBe(225.5);
    expect(file.reads).toHaveLength(1);
  });

  it('jumps past the audio to a movie header at the end', async () => {
    const mdat = box('mdat', zeros(40_000));
    const file = serve([...ftyp, ...mdat, ...box('moov', mvhd(600, be(18_000, 4)))]);
    expect(await file.duration()).toBe(30);
    expect(file.reads.map(([start]) => start)).toEqual([0, ftyp.length + mdat.length]);
  });

  it('reads 64-bit box sizes and durations', async () => {
    const mdat = [...be(1, 4), ...ascii('mdat'), ...be(40_016, 8), ...zeros(40_000)];
    const file = serve([...ftyp, ...mdat, ...box('moov', mvhd64(44_100, be(44_100 * 90, 8)))]);
    expect(await file.duration()).toBe(90);
  });

  it.each([
    ['no duration (a fragmented file)', mvhd(1000, zeros(4))],
    ['an unknown 32-bit duration', mvhd(1000, new Array(4).fill(0xff))],
    ['an unknown 64-bit duration', mvhd64(1000, new Array(8).fill(0xff))],
  ])('reports no length for %s', async (_name, header) => {
    expect(await serve([...ftyp, ...box('moov', header)]).duration()).toBeNaN();
  });

  // ffmpeg -movflags frag_keyframe: the movie header counts the first fragment
  // alone, and a box after the tracks says that more follow.
  it('reports no length for a file whose movie header counts one fragment', async () => {
    const moov = [...mvhd(1000, be(5016, 4)), ...box('trak', zeros(20_000)), ...box('mvex', [])];
    expect(await serve([...ftyp, ...box('moov', moov), ...zeros(100)]).duration()).toBeNaN();
  });

  it('keeps the length of a file with more tracks than it reads', async () => {
    const traks = Array.from({ length: 20 }, () => box('trak', zeros(17_000))).flat();
    const file = serve([...ftyp, ...box('moov', [...mvhd(1000, be(5000, 4)), ...traks])]);
    expect(await file.duration()).toBe(5);
    expect(file.reads.length).toBeLessThan(10);
  });

  it('gives up on a file that would take many reads', async () => {
    const junk = Array.from({ length: 20 }, () => box('free', zeros(17_000))).flat();
    const file = serve([...ftyp, ...junk, ...box('moov', mvhd(1000, be(1000, 4)))]);
    expect(await file.duration()).toBeNaN();
    expect(file.reads.length).toBeLessThan(10);
  });

  it('gives up on a box that runs to the end of the file', async () => {
    const mdat = [...zeros(4), ...ascii('mdat'), ...zeros(100)];
    expect(await serve([...ftyp, ...mdat]).duration()).toBeNaN();
  });
});

describe('readContainerDuration for WAV', () => {
  // 16-bit mono at 8 kHz: 16000 bytes a second.
  const fmt = [
    ...[...ascii('fmt '), ...le(16, 4)],
    ...[...le(1, 2), ...le(1, 2), ...le(8000, 4), ...le(16_000, 4), ...le(2, 2), ...le(16, 2)],
  ];
  const wav = (before: number[], dataSize: number) => [
    ...[...ascii('RIFF'), ...zeros(4), ...ascii('WAVE')],
    ...[...before, ...ascii('data'), ...le(dataSize, 4), ...zeros(48_000)],
  ];

  it('divides the audio size by the byte rate', async () => {
    const file = serve(wav(fmt, 48_000));
    expect(await file.duration()).toBe(3);
    expect(file.reads).toHaveLength(1);
  });

  it('skips the chunks around it, with their padding', async () => {
    const list = [...ascii('LIST'), ...le(20_001, 4), ...zeros(20_002)];
    // The tags after the audio are not audio.
    const file = serve([...wav([...fmt, ...list], 48_000), ...list]);
    expect(await file.duration()).toBe(3);
  });

  it.each([0, 0xffffffff])('uses the file size when the encoder left %i', async (size) => {
    expect(await serve(wav(fmt, size)).duration()).toBe(3);
  });

  it('needs no file size when the header has the audio size', async () => {
    expect(await serve(wav(fmt, 48_000), NaN).duration()).toBe(3);
    expect(await serve(wav(fmt, 0xffffffff), NaN).duration()).toBeNaN();
  });

  it('reports no length without a format', async () => {
    expect(await serve(wav([], 48_000)).duration()).toBeNaN();
  });
});

describe('readContainerDuration for FLAC', () => {
  const flac = (samples: number) => {
    // 20 bits of sample rate, 3 of channels, 5 of sample size, 36 of samples.
    const packed = (44_100n << 44n) | (1n << 41n) | (15n << 36n) | BigInt(samples);
    const info = Array.from({ length: 8 }, (_, i) => Number((packed >> BigInt(56 - i * 8)) & 255n));
    return [...ascii('fLaC'), 0, ...be(34, 3), ...zeros(10), ...info, ...zeros(16 + 1000)];
  };

  it('divides the samples by the sample rate', async () => {
    expect(await serve(flac(44_100 * 100_000)).duration()).toBe(100_000);
  });

  it('reports no length when the encoder left the samples out', async () => {
    expect(await serve(flac(0)).duration()).toBeNaN();
  });
});

describe('readContainerDuration for OGG', () => {
  const page = (granule: number[], serial: number, body: number[]) => {
    const lacing = [...new Array(Math.floor(body.length / 255)).fill(255), body.length % 255];
    return [
      ...[...ascii('OggS'), 0, 0, ...granule, ...le(serial, 4), ...zeros(8)],
      ...[lacing.length, ...lacing, ...body],
    ];
  };
  const vorbis = [1, ...ascii('vorbis'), ...zeros(4), 1, ...le(22_050, 4), ...zeros(14)];
  const opus = [...ascii('OpusHead'), 1, 1, ...le(312, 2), ...le(48_000, 4), ...zeros(3)];
  const audio = Array.from({ length: 20 }, () => page(le(5, 8), 7, zeros(4000))).flat();

  it('reads a Vorbis length from the last page', async () => {
    const file = serve([
      ...page(zeros(8), 7, vorbis),
      ...audio,
      ...page(le(22_050 * 60, 8), 7, []),
    ]);
    expect(await file.duration()).toBe(60);
    expect(file.reads).toHaveLength(2);
  });

  it('takes the pre-skip off an Opus length', async () => {
    const last = page(le(48_000 * 60 + 312, 8), 7, zeros(100));
    expect(await serve([...page(zeros(8), 7, opus), ...audio, ...last]).duration()).toBe(60);
  });

  it('ignores pages of another stream and pages where no packet ends', async () => {
    const file = serve([
      ...page(zeros(8), 7, vorbis),
      ...audio,
      ...page(le(22_050 * 60, 8), 7, zeros(100)),
      ...page(new Array(8).fill(0xff), 7, zeros(100)),
      ...page(le(22_050 * 90, 8), 8, zeros(100)),
    ]);
    expect(await file.duration()).toBe(60);
  });

  it('reports no length when the file size is unknown', async () => {
    const file = serve([...page(zeros(8), 7, vorbis), ...audio], NaN);
    expect(await file.duration()).toBeNaN();
    expect(file.reads).toHaveLength(1);
  });
});

describe('readContainerDuration for anything else', () => {
  it.each([
    ['an MP3', [0xff, 0xfb, 0x50, 0xc0, ...zeros(2000)]],
    ['an empty file', []],
    ['a cut-off signature', ascii('RIF')],
  ])('reports no length for %s', async (_name, bytes) => {
    const head = { bytes: new Uint8Array(bytes), total: bytes.length };
    expect(await readContainerDuration(head, async () => null)).toBeNaN();
  });
});
