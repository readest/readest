export const XRAY_ENTITY_TYPES = [
  'character',
  'location',
  'organization',
  'artifact',
  'term',
  'event',
  'concept',
] as const;

export type XRayEntityType = (typeof XRAY_ENTITY_TYPES)[number];

/** A verbatim quote from the book, and where it is. */
export interface XRayQuote {
  text: string;
  cfi: string;
}

/** Text that opens with a quotation mark of its own, which then shows only that one. */
export const QUOTED = /^[“"‘'«»„‚「『]/;

/** A quote or a mention as shown, in quotation marks. */
export const inQuotes = (text: string) => (QUOTED.test(text) ? text : `“${text}”`);

export interface XRayFact {
  key: string;
  value: string;
}

export interface XRayEntity {
  name: string;
  type: XRayEntityType;
  aliases: string[];
  description: string;
  /** Of a character, where the book tells. */
  gender?: 'female' | 'male';
  facts: XRayFact[];
  quotes: XRayQuote[];
}

export interface XRayRelationship {
  source: string;
  target: string;
  type: string;
  quotes: XRayQuote[];
}

interface XRayEvent {
  summary: string;
  quotes: XRayQuote[];
}

export interface XRayData {
  entities: XRayEntity[];
  relationships: XRayRelationship[];
  events: XRayEvent[];
}
