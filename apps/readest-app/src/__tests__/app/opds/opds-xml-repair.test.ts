import { expect, it } from 'vitest';
import { parseOPDSXML } from '@/app/opds/utils/opdsUtils';

it('repairs bare ampersands while preserving entities and CDATA in direct OPDS XML', () => {
  const doc = parseOPDSXML(
    '<feed xmlns="http://www.w3.org/2005/Atom"><title><![CDATA[A & B]]></title><link href="/book.zip?first=1&second=2&amp;third=3"/></feed>',
  );
  expect(doc.documentElement.localName).toBe('feed');
  expect(doc.querySelector('title')?.textContent).toBe('A & B');
  expect(doc.querySelector('link')?.getAttribute('href')).toBe(
    '/book.zip?first=1&second=2&third=3',
  );
});
