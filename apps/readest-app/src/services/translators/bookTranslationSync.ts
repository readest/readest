import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { SYNC_BOOK_TRANSLATIONS_DIR } from '@/services/sync/file/layout';

const FILE_NAME = /^([a-f0-9]{64})-([a-f0-9]{64})\.json$/;
const MAX_BYTES = 256 * 1024;
const LOOKUP_TIMEOUT_MS = 1500;
const LIST_TIMEOUT_MS = 10_000;
const LIST_TTL_MS = 30_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const digest = (data: Uint8Array) => bytesToHex(sha256(data));

const within = <T>(promise: Promise<T>, timeout: number) =>
  new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeout);
    const finish = (result: T | null) => {
      clearTimeout(timer);
      resolve(result);
    };
    void promise.then(finish, () => finish(null));
  });

const decodeTranslation = (bytes: ArrayBuffer | null, name: string): string | null => {
  if (!bytes || bytes.byteLength > MAX_BYTES) return null;
  const data = new Uint8Array(bytes);
  if (digest(data) !== FILE_NAME.exec(name)?.[2]) return null;
  try {
    const translation: unknown = JSON.parse(decoder.decode(data));
    return typeof translation === 'string' && translation.trim() ? translation : null;
  } catch {
    return null;
  }
};

const readListing = async (bookHash: string, kind: string, destination: BookDataDestination) => {
  const names = await within(destination.list(bookHash, kind), LIST_TIMEOUT_MS);
  if (!names) return null;
  const files = new Map<string, Set<string>>();
  for (const name of [...names].sort()) {
    const key = FILE_NAME.exec(name)?.[1];
    if (!key) continue;
    const matches = files.get(key) ?? new Set<string>();
    matches.add(name);
    files.set(key, matches);
  }
  return { destination, files, reads: new Map<string, Promise<string | null>>() };
};

const firstTranslation = (lookups: Promise<string | null>[]) =>
  new Promise<string | null>((resolve) => {
    void Promise.all(
      lookups.map(async (lookup) => {
        const translation = await lookup.catch(() => null);
        if (translation !== null) resolve(translation);
      }),
    ).then(() => resolve(null));
  });

// Only an opaque request hash and the translated result leave the device.
// Source text and provider credentials are never part of a sync payload.
export const createBookTranslationSync = (
  bookHash: string,
  getDestinations: () => Promise<readonly BookDataDestination[]>,
) => {
  const kind = SYNC_BOOK_TRANSLATIONS_DIR;
  const keyOf = (request: string) => digest(encoder.encode(JSON.stringify([bookHash, request])));
  let listings: Promise<ReturnType<typeof readListing>[]> | undefined;
  let expiresAt = 0;
  const list = () => {
    if (!listings || Date.now() >= expiresAt) {
      expiresAt = Date.now() + LIST_TTL_MS;
      listings = within(getDestinations(), LIST_TIMEOUT_MS).then((available) =>
        (available ?? []).map((destination) => readListing(bookHash, kind, destination)),
      );
    }
    return listings;
  };
  return {
    async read(request: string): Promise<string | null> {
      const key = keyOf(request);
      const found = list().then((available) =>
        firstTranslation(
          available.map(async (listing) => {
            const entry = await listing;
            const names = entry?.files.get(key);
            if (!entry || !names?.size) return null;
            const { destination, reads } = entry;
            const pending = reads.get(key);
            if (pending) return pending;
            const read = async () => {
              for (const name of names) {
                const bytes = await destination.read(bookHash, kind, name);
                const translation = decodeTranslation(bytes, name);
                if (translation) return translation;
                names.delete(name);
              }
              return null;
            };
            const lookup = within(read(), LOOKUP_TIMEOUT_MS);
            reads.set(key, lookup);
            try {
              return await lookup;
            } finally {
              reads.delete(key);
            }
          }),
        ),
      );
      return within(found, LOOKUP_TIMEOUT_MS);
    },
    async write(request: string, translation: string): Promise<void> {
      if (!request || !translation.trim()) return;
      const bytes = encoder.encode(JSON.stringify(translation));
      if (bytes.byteLength > MAX_BYTES) return;
      const key = keyOf(request);
      const name = key + '-' + digest(bytes) + '.json';
      await Promise.all(
        (await list()).map(async (listing) => {
          const entry = await listing;
          if (!entry) return;
          const { destination, files, reads } = entry;
          await reads.get(key);
          if (files.get(key)?.size) return;
          files.set(key, new Set([name]));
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
