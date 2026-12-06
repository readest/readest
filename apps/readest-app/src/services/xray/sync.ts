import { pushBookData, type BookDataListings } from '@/services/sync/bookData/engine';
import type { BookDataDestination } from '@/services/sync/bookData/types';
import { SYNC_BOOK_XRAY_DIR } from '@/services/sync/file/layout';
import type { AppService } from '@/types/system';
import { md5Fingerprint } from '@/utils/md5';
import {
  checkpointXRay,
  getXRayBatches,
  getXRayGeneration,
  replaceXRay,
  type XRayBatch,
} from './store';
import type { XRayData } from './types';

// A book's X-Ray syncs as a file per batch, holding its end CFI and data:
// `<generation>-<start>-<end>-<previous>-<hash>.json`. A batch starts where
// the one before it, `previous` (0 for none), ends, and was read knowing what
// the ones before it found. A Clear leaves `<generation>.json`: the batches before it
// stay behind.
const BATCH = /^(\d+)-(\d+)-(\d+)-([0-9a-f]+)-([0-9a-f]+)\.json$/;
const CLEAR = /^(\d+)\.json$/;
const NONE = '0';

interface Link {
  start: number;
  end: number;
  previous: string;
  hash: string;
  batch?: XRayBatch;
  file?: string;
}

/** `batches` as links, each with the name and body of its file. */
const linksOf = (generation: number, batches: readonly XRayBatch[]) => {
  let previous = NONE;
  return batches.map((batch, i) => {
    const start = batches[i - 1]?.position ?? 0;
    const body = JSON.stringify({ endCfi: batch.endCfi, data: batch.data });
    // Of the batches up to it: two that read the same after different ones differ.
    const hash = md5Fingerprint(`${previous}\n${body}`);
    const file = `${generation}-${start}-${batch.position}-${previous}-${hash}.json`;
    const link = { start, end: batch.position, previous, hash, batch, file, body };
    previous = hash;
    return link;
  });
};

/** The links that read furthest from the start of the book; the first one met wins a tie. */
const furthest = (links: readonly Link[]): Link[] => {
  const after = new Map<string, Link[]>();
  for (const link of links) {
    const key = `${link.start}:${link.previous}`;
    after.set(key, [...(after.get(key) ?? []), link]);
  }
  const paths = new Map<string, Link[]>();
  const pathFrom = (at: number, previous: string): Link[] => {
    const key = `${at}:${previous}`;
    let best = paths.get(key);
    if (best) return best;
    best = [];
    for (const link of after.get(key) ?? []) {
      const path = [link, ...pathFrom(link.end, link.hash)];
      if (path.at(-1)!.end > (best.at(-1)?.end ?? at)) best = path;
    }
    paths.set(key, best);
    return best;
  };
  return pathFrom(0, NONE);
};

const readBatch = async (
  dest: BookDataDestination,
  bookHash: string,
  file: string,
  position: number,
): Promise<XRayBatch | null> => {
  const body = await dest.read(bookHash, SYNC_BOOK_XRAY_DIR, file).catch(() => null);
  if (!body) return null;
  try {
    const { endCfi, data } = JSON.parse(new TextDecoder().decode(body)) as {
      endCfi?: unknown;
      data?: XRayData;
    };
    const lists = [data?.entities, data?.relationships, data?.events];
    return typeof endCfi === 'string' && lists.every(Array.isArray)
      ? { position, endCfi, data: data! }
      : null;
  } catch {
    return null;
  }
};

/**
 * Brings a book's X-Ray up to what `destinations` hold: a newer Clear, or
 * batches that read further than the stored ones, which they replace. Then
 * sends them what they lack. Whether the stored X-Ray changed.
 */
export const syncXRay = async (
  appService: AppService,
  bookHash: string,
  destinations: readonly BookDataDestination[],
): Promise<boolean> => {
  const listings: BookDataListings = new Map();
  const remote = new Map<string, BookDataDestination>();
  for (const dest of destinations) {
    try {
      const files = await dest.list(bookHash, SYNC_BOOK_XRAY_DIR);
      listings.set(dest.id, files);
      for (const file of files ?? []) if (!remote.has(file)) remote.set(file, dest);
    } catch (err) {
      console.warn(`X-Ray listing on ${dest.id} failed`, err);
    }
  }

  const stored = await getXRayBatches(appService, bookHash);
  let generation = await getXRayGeneration(appService, bookHash);
  let batches = stored;
  for (const file of remote.keys()) {
    const cleared = Number((BATCH.exec(file) ?? CLEAR.exec(file))?.[1] ?? 0);
    if (cleared > generation) {
      generation = cleared;
      batches = [];
    }
  }
  const links: Link[] = linksOf(generation, batches);
  for (const file of remote.keys()) {
    const [, of, start, end, previous, hash] = BATCH.exec(file) ?? [];
    if (Number(of) === generation && Number(end) > Number(start)) {
      links.push({
        start: Number(start),
        end: Number(end),
        previous: previous!,
        hash: hash!,
        file,
      });
    }
  }
  const chain = furthest(links);
  if ((chain.at(-1)?.end ?? 0) > (batches.at(-1)?.position ?? 0)) {
    const read = await Promise.all(
      chain.map(
        ({ batch, file, end }) => batch ?? readBatch(remote.get(file!)!, bookHash, file!, end),
      ),
    );
    // All or nothing: a gap would read as the book never saying it.
    if (read.every(Boolean)) batches = read as XRayBatch[];
  }
  const changed = batches !== stored;
  if (changed) {
    await replaceXRay(appService, bookHash, generation, batches);
    await checkpointXRay(appService);
  }

  const files = new Map<string, string>();
  if (generation) files.set(`${generation}.json`, '{}');
  for (const { file, body } of linksOf(generation, batches)) files.set(file, body);
  await pushBookData(
    {
      id: SYNC_BOOK_XRAY_DIR,
      listLocal: async () => [...files.keys()],
      filesOf: (file) => [file],
      contentTypeOf: () => 'application/json',
      readLocal: async (file) => new TextEncoder().encode(files.get(file)).buffer as ArrayBuffer,
      // Taken in above, in reading order.
      unitOf: () => null,
      hasLocal: async (file) => files.has(file),
      importUnit: async () => false,
    },
    bookHash,
    [...destinations],
    listings,
  );
  return changed;
};
