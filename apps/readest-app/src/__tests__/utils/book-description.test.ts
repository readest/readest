import { describe, expect, it } from 'vitest';

import { createBookFilter } from '@/app/library/utils/libraryUtils';
import type { Book } from '@/types/book';
import { formatDescription } from '@/utils/book';

describe('formatDescription', () => {
  it.each([
    ['<p>Don&#8217;t miss it: Rock &amp; Roll.</p>', 'Don’t miss it: Rock & Roll.'],
    ['<p>Caf&#233;, caf&#xE9;, caf&eacute;</p>', 'Café, café, café'],
    ['She said &quot;I&#39;m in&quot;&nbsp;and left &#128512;', 'She said "I\'m in" and left 😀'],
    ['<p>&nbsp;</p>', ''],
    // One level only: an escaped entity or tag is text.
    ['Caf&amp;#233; &lt;b&gt;bold&lt;/b&gt;', 'Caf&#233; <b>bold</b>'],
  ])('decodes the entities of %j', (description, expected) => {
    expect(formatDescription(description)).toBe(expected);
  });

  it.each([
    'Plain text, 5 < 6',
    'a < b and c > d',
    'I <3 books',
    'Q&A by AT&T, R&D; more at https://example.com/?book=1&section=2&copy=3',
  ])('keeps %j as it is', (description) => {
    expect(formatDescription(description)).toBe(description);
  });

  it('removes tags and comments', () => {
    const html = '<!-- note --><div class="x">One<br/>\n<em>two</em></div> three</p> <a href="#';
    expect(formatDescription(html)).toBe('One\ntwo three');
  });

  it('reads a language map, and nothing from a missing description', () => {
    expect(formatDescription({ en: 'Rock &amp; Roll' })).toBe('Rock & Roll');
    expect(formatDescription('')).toBe('');
    expect(formatDescription(undefined)).toBe('');
  });

  it('lets a search of the field find the decoded letters', () => {
    const metadata = { description: '<p>Caf&#233; de Flore &amp; Co.</p>' };
    const book = { hash: 'cafe', title: 'Cafe', author: 'A', format: 'EPUB', metadata } as Book;
    expect(createBookFilter('description:"café de flore & co"')(book)).toBe(true);
  });

  it.each([
    ['Rock&nbsp;Roll', '"rock roll"'],
    ['Rock&#160;Roll', '"rock roll"'],
    ['An extra&#173;ordinary tale', 'extraordinary'],
    ['An extra&#8203;ordinary tale', 'extraordinary'],
  ])('finds the words of %j as they are typed', (description, words) => {
    const metadata = { description };
    const book = { hash: 'typed', title: 'T', author: 'A', format: 'EPUB', metadata } as Book;
    expect(createBookFilter(`description:${words}`)(book)).toBe(true);
  });

  it('keeps the joiners that Persian words and emoji are written with', () => {
    expect(formatDescription('می&zwnj;خواهم 👩&zwj;🚀')).toBe('می\u200cخواهم 👩\u200d🚀');
  });
});
