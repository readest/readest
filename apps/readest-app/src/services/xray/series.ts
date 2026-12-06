import { XRay } from './snapshot';
import type { XRayData } from './types';

/**
 * What the earlier books of a series tell of their names (#8242): entries and
 * relationships, without the quotes and events, which point into those books.
 */
export const seriesXRay = (books: readonly XRayData[][]): XRay => {
  const xray = new XRay();
  for (const { entities, relationships } of books.flat()) {
    xray.add({
      entities: entities.map((entity) => ({ ...entity, quotes: [] })),
      relationships: relationships.map((relationship) => ({ ...relationship, quotes: [] })),
      events: [],
    });
  }
  return xray;
};

/** A book's own X-Ray, then the entries of the earlier books that it has none of. */
export const withSeries = (own: XRay | null, series: XRay): XRay => {
  const xray = new XRay();
  if (own) xray.add(own);
  xray.add({
    entities: series.entities.filter(
      ({ name, aliases }) => ![name, ...aliases].some((known) => own?.find(known)),
    ),
    relationships: series.relationships,
    events: [],
  });
  return xray;
};
