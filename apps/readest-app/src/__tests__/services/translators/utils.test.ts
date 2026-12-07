import { describe, expect, it } from 'vitest';
import { splitTextIntoSentenceChunks } from '@/services/translators/utils';

describe('splitTextIntoSentenceChunks', () => {
  it('returns short text unchanged', () => {
    expect(splitTextIntoSentenceChunks('Hello world.', 600, 250)).toEqual(['Hello world.']);
  });

  it('keeps date initialisms whole instead of cutting mid-sentence', () => {
    // Regression: a naive split on `.` treated `B. C.` / `A. D.` as sentence ends
    // and cut between `A. D.` and `90`, which Yandex then mistranslated.
    const dateSentence =
      'There has been greater agreement as to the probability that the third portion of the Hebrew Bible, the Writings, did not attain to full canonicity prior to the end of the first century A. D., though it is not clear whether this occurred at the rabbinic Council of Jamnia (A. D. 90).';
    const bcSentence =
      'Still others have held that the Pentateuch did not attain full canonicity until the fourth century B. C. and the prophetic books not until about 200 B. C.';
    const filler = 'This is an ordinary sentence about nothing in particular. ';
    const text = `${filler.repeat(8)}${bcSentence} ${dateSentence}`;

    // Yandex's real limits: 600-char requests, sentences over 250 pre-split at clauses.
    const chunks = splitTextIntoSentenceChunks(text, 600, 250);

    expect(chunks.join('')).toBe(text);
    expect(chunks.every((chunk) => chunk.length <= 600)).toBe(true);
    // Clause splitting only cuts at commas, never inside `A. D. 90` or `B. C.`.
    expect(chunks.some((chunk) => chunk.includes('(A. D. 90).'))).toBe(true);
    expect(chunks.some((chunk) => chunk.includes('until the fourth century B. C. and'))).toBe(true);
  });

  it('keeps a title abbreviation with its capitalized name', () => {
    const text = 'Mr. Smith went home. He was tired.';

    const chunks = splitTextIntoSentenceChunks(text, 25, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('Mr. Smith went home. ');
  });

  it('keeps a place-name abbreviation with its capitalized name', () => {
    const text = 'Mt. Everest is tall. Many climb it.';

    const chunks = splitTextIntoSentenceChunks(text, 25, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('Mt. Everest is tall. ');
  });

  it('keeps a book reference with its number', () => {
    const text = 'She read Vol. 2. Then she slept.';

    const chunks = splitTextIntoSentenceChunks(text, 25, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('She read Vol. 2. ');
  });

  it('keeps a month abbreviation with its date', () => {
    const text = 'It happened on Jan. 5 in Rome. Everyone agreed.';

    const chunks = splitTextIntoSentenceChunks(text, 40, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('It happened on Jan. 5 in Rome. ');
  });

  it('still splits a real sentence after etc.', () => {
    // `etc.` is intentionally not glued: Intl already handles it mid-sentence,
    // and gluing it would swallow a genuine following sentence.
    const text = 'He brought apples, etc. She left.';

    const chunks = splitTextIntoSentenceChunks(text, 28, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('He brought apples, etc. ');
  });

  it('does not glue an org suffix that ends a real sentence', () => {
    // `Corp.` is deliberately absent from the list: it can end a sentence, and
    // gluing it would merge two real sentences.
    const text = 'He works at Acme Corp. She left.';

    const chunks = splitTextIntoSentenceChunks(text, 27, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('He works at Acme Corp. ');
    expect(chunks[0]).not.toContain('She left');
  });

  it('packs whole sentences and never cuts one across chunks', () => {
    const sentence = 'This is a fairly long sentence used for chunking tests. ';
    const text = sentence.repeat(20);

    const chunks = splitTextIntoSentenceChunks(text, 600, 600);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(text);
    expect(chunks.every((chunk) => chunk.length <= 600)).toBe(true);
    expect(chunks.slice(0, -1).every((chunk) => chunk.endsWith('. '))).toBe(true);
  });

  it('falls back to grapheme-safe splitting when a sentence has no clause boundary', () => {
    const grapheme = '👩‍👩‍👧‍👦';
    const text = `${'x'.repeat(595)}${grapheme}tail`;

    const chunks = splitTextIntoSentenceChunks(text, 600, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toHaveLength(595);
    expect(chunks[1]!.startsWith(grapheme)).toBe(true);
  });

  it('treats a sentence-final letter as a boundary, not an initialism', () => {
    // "plan B." ends a sentence; the following sentence must not be glued onto it.
    const second = `This ${'word '.repeat(116)}ends.`;
    const text = `We chose plan B. ${second}`;

    const chunks = splitTextIntoSentenceChunks(text, 600, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('We chose plan B. ');
    expect(chunks[1]).toBe(second);
    expect(chunks.every((chunk) => chunk.length <= 600)).toBe(true);
  });

  it('does not glue an ambiguous abbreviation before a new sentence', () => {
    // "No." here is the answer, not "No. 5"; the next sentence stays separate.
    const second = `${'She walked '.repeat(54)}home.`;
    const text = `No. ${second}`;

    const chunks = splitTextIntoSentenceChunks(text, 600, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('No. ');
    expect(chunks[1]).toBe(second);
  });

  it('keeps an ambiguous abbreviation before a number', () => {
    const text = 'See No. 5 on the list. That is all.';

    const chunks = splitTextIntoSentenceChunks(text, 25, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('See No. 5 on the list. ');
  });

  it('does not treat an ordinary word like sat. as an abbreviation', () => {
    const text = 'He sat. She left.';

    const chunks = splitTextIntoSentenceChunks(text, 12, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('He sat. ');
  });

  it('does not glue a compact acronym onto a following sentence', () => {
    // "U.S." ends the sentence; the next sentence fits on its own and must not
    // be merged and then split mid-way.
    const second = `This ${'word '.repeat(116)}ends.`;
    const text = `He lives in the U.S. ${second}`;

    const chunks = splitTextIntoSentenceChunks(text, 600, 250);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('He lives in the U.S. ');
    expect(chunks[1]).toBe(second);
    expect(chunks.every((chunk) => chunk.length <= 600)).toBe(true);
  });

  it('does not glue a name suffix onto a following sentence', () => {
    // "Jr." is a suffix, not a prefix: it can end a sentence.
    const second = `This ${'word '.repeat(116)}ends.`;
    const text = `He met John Smith Jr. ${second}`;

    const chunks = splitTextIntoSentenceChunks(text, 600, 250);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('He met John Smith Jr. ');
    expect(chunks[1]).toBe(second);
  });

  it('keeps spaced personal initials with the name that follows', () => {
    const text = 'J. R. R. Tolkien wrote it. C. S. Lewis read it.';

    const chunks = splitTextIntoSentenceChunks(text, 30, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('J. R. R. Tolkien wrote it. ');
    expect(chunks[1]).toBe('C. S. Lewis read it.');
  });

  it('treats a measurement unit after a number as a sentence end', () => {
    // "6 ft." is a measurement, not the place prefix "Ft.": the next sentence
    // must stay separate and intact.
    const second = `This ${'word '.repeat(116)}ends.`;
    const text = `It is 6 ft. ${second}`;

    const chunks = splitTextIntoSentenceChunks(text, 600, 250);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('It is 6 ft. ');
    expect(chunks[1]).toBe(second);
  });

  it('still glues a place prefix that is not preceded by a number', () => {
    const text = 'He visited Ft. Knox. It was secure.';

    const chunks = splitTextIntoSentenceChunks(text, 25, 600);

    expect(chunks.join('')).toBe(text);
    expect(chunks[0]).toBe('He visited Ft. Knox. ');
  });

  it('keeps a numbered place name together', () => {
    // "10 St. James" is an address, not the ordinal "1st.". A long first sentence
    // fills the first request, so the address must occupy the second chunk whole;
    // splitting "10 St." from "James Street." would leak part of it into chunk one.
    const address = 'Meet me at 10 St. James Street.';
    const text = `${'Words '.repeat(95)}end here. ${address}`;

    const chunks = splitTextIntoSentenceChunks(text, 600, 250);

    expect(chunks.join('')).toBe(text);
    expect(chunks[1]).toBe(address);
  });
});
