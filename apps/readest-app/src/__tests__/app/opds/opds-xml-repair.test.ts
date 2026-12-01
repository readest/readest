// jsdom parses XML strictly, as browsers do; happy-dom accepts a bare `&` in
// an attribute and rejects CDATA.
import { describe, expect, it } from 'vitest';
import { parseOPDSXML } from '@/app/opds/utils/opdsUtils';

describe('parseOPDSXML', () => {
  // The proxy escapes these in the feeds it relays; a same-origin feed is
  // fetched directly, without it (#8126).
  it('escapes bare ampersands, leaving entities and CDATA alone', () => {
    const doc = parseOPDSXML(
      '<feed xmlns="http://www.w3.org/2005/Atom"><title><![CDATA[A & B]]></title>' +
        '<link href="/get?id=1&format=epub&amp;v=2"/></feed>',
    );
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.querySelector('title')?.textContent).toBe('A & B');
    expect(doc.querySelector('link')?.getAttribute('href')).toBe('/get?id=1&format=epub&v=2');
  });
});
