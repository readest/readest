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

// A book's X-Ray syncs as a file per batch, `<generation>-<start>-<end>-<hash>.json`
// holding its end CFI and data; a batch starts where the one before it ends.
// A Clear leaves `<generation>.json`: the batches before it stay behind.
const BATCH = /^(\d+)-(\d+)-(\d+)-[0-9a-f]+\.json$/;
const CLEAR = /^(\d+)\.json$/;

interface Link {
  start: number;
  end: number;
  batch?: XRayBatch;
  file?: string;
}

/** The links that read furthest from the start of the book; the first one met wins a tie. */
const furthest = (links: readonly Link[]): Link[] => {
  const from = new Map<number, Link[]>();
  for (const link of links) from.set(link.start, [...(from.get(link.start) ?? []), link]);
  const paths = new Map<number, Link[]>();
  const pathFrom = (at: number): Link[] => {
    let best = paths.get(at);
    if (best) return best;
    best = [];
    for (const link of from.get(at) ?? []) {
      const path = [link, ...pathFrom(link.end)];
      if (path.at(-1)!.end > (best.at(-1)?.end ?? at)) best = path;
    }
    paths.set(at, best);
    return best;
  };
  return pathFrom(0);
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
  const links: Link[] = batches.map((batch, i) => ({
    start: batches[i - 1]?.position ?? 0,
    end: batch.position,
    batch,
  }));
  for (const file of remote.keys()) {
    const [, of, start, end] = BATCH.exec(file)?.map(Number) ?? [];
    if (of === generation && end! > start!) links.push({ start: start!, end: end!, file });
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
  batches.forEach(({ position, endCfi, data }, i) => {
    const body = JSON.stringify({ endCfi, data });
    const start = batches[i - 1]?.position ?? 0;
    files.set(`${generation}-${start}-${position}-${md5Fingerprint(body)}.json`, body);
  });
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
