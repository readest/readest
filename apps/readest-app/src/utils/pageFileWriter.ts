/** The channel PageFileWriter.kt adds to the page on Android. */
interface FileWriterChannel extends EventTarget {
  postMessage(message: ArrayBuffer): void;
}

const PIECE_BYTES = 4 * 1024 * 1024;

/** Missing on other platforms and in a WebView too old to pass binary messages. */
export const getFileWriterChannel = () =>
  (globalThis as { readestFileWriter?: FileWriterChannel }).readestFileWriter;

function sendPiece(channel: FileWriterChannel, id: string, bytes: Uint8Array) {
  const message = new Uint8Array(id.length + bytes.length);
  new TextEncoder().encodeInto(id, message);
  message.set(bytes, id.length);
  return new Promise<void>((resolve, reject) => {
    const onReply = (event: Event) => {
      const reply = (event as MessageEvent<string>).data;
      if (!reply.startsWith(id)) return;
      channel.removeEventListener('message', onReply);
      const error = reply.slice(id.length);
      if (error) reject(new Error(error));
      else resolve();
    };
    channel.addEventListener('message', onReply);
    channel.postMessage(message.buffer);
  });
}

/** Append `bytes` to `<id>.part` in the app cache. `id` is a UUID. */
export async function appendToCacheFile(channel: FileWriterChannel, id: string, bytes: Uint8Array) {
  for (let at = 0; at === 0 || at < bytes.length; at += PIECE_BYTES) {
    await sendPiece(channel, id, bytes.subarray(at, at + PIECE_BYTES));
  }
}
