// A made-up MP3 (24 kHz, 48 kbit/s) whose frames, 24 ms each, carry their number.

const FRAME_BYTES = 144;
export const FRAME_SECONDS = 0.024;

export const fakeMP3 = (seconds: number): Uint8Array<ArrayBuffer> => {
  const frames = Math.round(seconds / FRAME_SECONDS);
  const bytes = new Uint8Array(frames * FRAME_BYTES);
  for (let i = 0; i < frames; i++) {
    bytes.set([0xff, 0xf3, 0x64, 0xc0, i >> 8, i & 0xff], i * FRAME_BYTES);
  }
  return bytes;
};

// The seconds of the whole recording that a piece of it holds.
export const heldBy = (piece: ArrayBuffer): [from: number, to: number] => {
  const bytes = new DataView(piece);
  const from = bytes.getUint16(4);
  return [from * FRAME_SECONDS, (from + piece.byteLength / FRAME_BYTES) * FRAME_SECONDS];
};

// Half a second per word, and half a second more after each sentence. Services
// that time the words of a text answer with both.
export const fakeSpeech = (text: string) => {
  let at = 0;
  const words = [...text.matchAll(/[\p{L}\p{N}'’-]+(\W*)/gu)].map(([word, after]) => {
    const start = at;
    at += /[.!?。]/.test(after!) ? 1 : 0.5;
    return { text: word.slice(0, word.length - after!.length), start, end: start + 0.45 };
  });
  return { audio: fakeMP3(at), words };
};
