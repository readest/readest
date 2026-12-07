import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { SYNC_BOOK_TRANSLATIONS_DIR } from '@/services/sync/file/layout';

const FILE_NAME = /^([a-f0-9]{64})-([a-f0-9]{64})\.json$/;
const MAX_BYTES = 256 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const digest = (data: Uint8Array) => bytesToHex(sha256(data));

// Only an opaque request hash and the translated result leave the device.
// Source text and provider credentials are never part of a sync payload.
export const createBookTranslationSync = (
  bookHash: string,
  destinations: Promise<readonly BookDataDestination[]>,
) => {
  const kind = SYNC_BOOK_TRANSLATIONS_DIR;
  const keyOf = (request: string) => digest(encoder.encode(JSON.stringify([bookHash, request])));
  let listings:
    | Promise<{ destination: BookDataDestination; files: Map<string, string[]> }[]>
    | undefined;
  const list = () =>
    (listings ??= destinations
      .catch(() => [])
      .then(async (available) => {
        const results = await Promise.all(
          available.map(async (destination) => {
            const names = await destination.list(bookHash, kind).catch(() => null);
            if (!names) return null;
            const files = new Map<string, string[]>();
            for (const name of [...names].sort()) {
              const key = FILE_NAME.exec(name)?.[1];
              if (!key) continue;
              const existing = files.get(key) ?? [];
              existing.push(name);
              files.set(key, existing);
            }
            return { destination, files };
          }),
        );
        return results.filter((result) => result !== null);
      }));
  return {
    async read(request: string): Promise<string | null> {
      const key = keyOf(request);
      for (const { destination, files } of await list()) {
        for (const name of files.get(key) ?? []) {
          const bytes = await destination.read(bookHash, kind, name).catch(() => null);
          if (!bytes || bytes.byteLength > MAX_BYTES) continue;
          const data = new Uint8Array(bytes);
          if (digest(data) !== FILE_NAME.exec(name)?.[2]) continue;
          try {
            const translation: unknown = JSON.parse(decoder.decode(data));
            if (typeof translation === 'string' && translation.trim()) return translation;
          } catch {
            // Another destination may have a readable copy.
          }
        }
      }
      return null;
    },
    async write(request: string, translation: string): Promise<void> {
      if (!request || !translation.trim()) return;
      const bytes = encoder.encode(JSON.stringify(translation));
      if (bytes.byteLength > MAX_BYTES) return;
      const key = keyOf(request);
      const name = key + '-' + digest(bytes) + '.json';
      await Promise.all(
        (await list()).map(async ({ destination, files }) => {
          if (files.has(key)) return;
          files.set(key, [name]);
          try {
            await destination.write(
              bookHash,
              kind,
              name,
              bytes.buffer as ArrayBuffer,
              'application/json',
            );
          } catch {
            files.delete(key);
          }
        }),
      );
    },
  };
};
