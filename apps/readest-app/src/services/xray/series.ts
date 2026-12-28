import { XRay, xrayKey } from './snapshot';
import type { XRayData, XRayEntity } from './types';

export const sameBookHashes = (a: string[], b: string[]) =>
  a.length === b.length && a.every((hash, i) => hash === b[i]);

/**
 * What the earlier books of a series tell of their names (#8242): entries and
 * relationships, without the quotes and events, which point into those books.
 */
export const addSharedBatch = (xray: XRay, { entities, relationships }: XRayData) => {
  xray.add({
    entities: entities.map((entity) => ({ ...entity, quotes: [] })),
    relationships: relationships.map((relationship) => ({ ...relationship, quotes: [] })),
    events: [],
  });
};

export const seriesXRay = (books: readonly XRayData[][]): XRay => {
  const xray = new XRay();
  for (const book of books) {
    for (const batch of book) addSharedBatch(xray, batch);
  }
  return xray;
};

// One entity, as `XRay.add` tells: a name of one is a name of the other; a
// shared alias alone, such as "the captain", is not enough.
const isOwn = (own: XRay, { name, aliases }: XRayEntity) =>
  !!own.find(name) ||
  aliases.some((alias) => xrayKey(own.find(alias)?.name ?? '') === xrayKey(alias));

/** A book's own X-Ray, then the entries of the earlier books that it has none of. */
export const withSeries = (own: XRay | null, series: XRay): XRay => {
  const xray = new XRay();
  if (own) xray.add(own);
  xray.add({
    entities: own ? series.entities.filter((entity) => !isOwn(own, entity)) : series.entities,
    relationships: series.relationships,
    events: [],
  });
  return xray;
};
