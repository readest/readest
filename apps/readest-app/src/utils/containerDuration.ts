// Reading the length of an M4B, M4A, WAV, FLAC or OGG file from its own header,
// a few KB at a time, as mp3Duration.ts does for an MP3.
//
// A catalog that needs a password leaves no other way: the media element can't
// send the credentials, and the whole file is what this avoids (#9410).

export interface FilePart {
  bytes: Uint8Array;
  /** Size of the whole file, NaN when the server didn't say. */
  total: number;
}

/** Up to `length` bytes from `start`, or null when they can't be had. */
export type ReadPart = (start: number, length: number) => Promise<FilePart | null>;

type ViewAt = (at: number, length: number) => Promise<DataView | null>;

const PART_BYTES = 16384;

/** Reads after the first: enough to jump past the audio, cover art and padding. */
const MAX_JUMPS = 4;

/** The largest an OGG page can be, so the end of a file this long holds the last one. */
const MAX_OGG_PAGE_BYTES = 65307;

const tag = (text: string): number =>
  [...text].reduce((value, char) => value * 256 + char.charCodeAt(0), 0);

/** Views into the file by offset, reading on only when the last part lacks them. */
const createViewAt = (head: FilePart, read: ReadPart): ViewAt => {
  let bytes = head.bytes;
  let start = 0;
  let jumps = 0;
  return async (at, length) => {
    if (at < start || at + length > start + bytes.length) {
      if (++jumps > MAX_JUMPS) return null;
      const part = await read(at, PART_BYTES);
      if (!part || part.bytes.length < length) return null;
      bytes = part.bytes;
      start = at;
    }
    return new DataView(bytes.buffer, bytes.byteOffset + at - start, length);
  };
};

/** The movie header (`moov` > `mvhd`), which can sit before or after the audio. */
const mp4Duration = async (viewAt: ViewAt): Promise<number> => {
  let at = 0;
  let end = Infinity;
  let seconds = NaN;
  while (at < end) {
    const box = await viewAt(at, 16);
    if (!box) break;
    const size32 = box.getUint32(0);
    const headerSize = size32 === 1 ? 16 : 8;
    const size = size32 === 1 ? Number(box.getBigUint64(8)) : size32;
    if (size < headerSize) break; // runs to the end of the file, or corrupt
    const type = box.getUint32(4);
    // More audio follows in fragments, which the movie header may not count.
    if (type === tag('mvex')) return NaN;
    if (type === tag('mvhd')) {
      const body = await viewAt(at + headerSize, 32);
      if (!body) break;
      const wide = body.getUint8(0) === 1;
      const duration = wide ? body.getBigUint64(24) : BigInt(body.getUint32(16));
      // All ones means the length is unknown.
      if (duration === (wide ? 0xffffffffffffffffn : 0xffffffffn)) return NaN;
      seconds = Number(duration) / body.getUint32(wide ? 20 : 12);
    }
    if (type === tag('moov')) end = at + size;
    at += type === tag('moov') ? headerSize : size;
  }
  return seconds;
};

const wavDuration = async (viewAt: ViewAt, total: number): Promise<number> => {
  let byteRate = 0;
  let at = 12;
  for (;;) {
    const chunk = await viewAt(at, 8);
    if (!chunk) return NaN;
    const id = chunk.getUint32(0);
    const size = chunk.getUint32(4, true);
    at += 8;
    if (id === tag('data')) {
      // An encoder that couldn't go back to fill the size in left 0 or all ones.
      const stated = size && size !== 0xffffffff ? size : Infinity;
      return Math.min(stated, total > 0 ? total - at : Infinity) / byteRate;
    }
    if (id === tag('fmt ')) byteRate = (await viewAt(at, 12))?.getUint32(8, true) ?? 0;
    at += size + (size % 2);
  }
};

const flacDuration = async (viewAt: ViewAt): Promise<number> => {
  // STREAMINFO always comes first: 20 bits of sample rate, 8 of layout, 36 of samples.
  const packed = (await viewAt(18, 8))?.getBigUint64(0);
  if (packed === undefined) return NaN;
  return Number(packed & 0xfffffffffn) / Number(packed >> 44n);
};

/** The last page's position, over the sample rate the first page gives. */
const oggDuration = async (viewAt: ViewAt, total: number, read: ReadPart): Promise<number> => {
  const page = await viewAt(0, 27);
  if (!page || !(total > 0)) return NaN;
  const codec = await viewAt(27 + page.getUint8(26), 16);
  if (!codec) return NaN;
  const isOpus = codec.getUint32(0) === tag('Opus');
  const isVorbis = codec.getUint32(0) === tag('\x01vor');
  if (!isOpus && !isVorbis) return NaN;
  const sampleRate = isOpus ? 48000 : codec.getUint32(12, true);
  const preSkip = isOpus ? codec.getUint16(10, true) : 0;

  const end = await read(Math.max(0, total - MAX_OGG_PAGE_BYTES), MAX_OGG_PAGE_BYTES);
  if (!end) return NaN;
  const view = new DataView(end.bytes.buffer, end.bytes.byteOffset, end.bytes.length);
  for (let at = view.byteLength - 27; at >= 0; at--) {
    if (view.getUint32(at) !== tag('OggS')) continue;
    if (view.getUint32(at + 14) !== page.getUint32(14)) continue; // another stream
    const position = view.getBigInt64(at + 6, true);
    if (position < 0n) continue; // no packet ends on this page
    return (Number(position) - preSkip) / sampleRate;
  }
  return NaN;
};

/**
 * Length in seconds of the audio file that starts with `head`, told by its
 * signature rather than the type a feed gives it. NaN when it is another kind
 * of file or its header doesn't say.
 */
export const readContainerDuration = async (head: FilePart, read: ReadPart): Promise<number> => {
  const viewAt = createViewAt(head, read);
  const { bytes, total } = head;
  const signature = String.fromCharCode(...bytes.subarray(0, 12));
  let duration = NaN;
  if (signature.startsWith('ftyp', 4)) duration = await mp4Duration(viewAt);
  else if (/^RIFF[^]{4}WAVE/.test(signature)) duration = await wavDuration(viewAt, total);
  else if (signature.startsWith('fLaC')) duration = await flacDuration(viewAt);
  else if (signature.startsWith('OggS')) duration = await oggDuration(viewAt, total, read);
  return Number.isFinite(duration) && duration > 0 ? duration : NaN;
};
