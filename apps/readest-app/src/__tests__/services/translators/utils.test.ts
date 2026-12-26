// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { splitTextIntoSentenceChunks } from '@/services/translators/utils';

describe('splitTextIntoSentenceChunks', () => {
  // The paragraph from #8462 at Yandex's limits: 600-character requests,
  // sentences over 250 split at clauses.
  it('never cuts a sentence at the initials of A. D. or B. C.', () => {
    const filler = 'This is an ordinary sentence about nothing in particular. '.repeat(8);
    const bc =
      'Still others have held that the Pentateuch did not attain full canonicity until the fourth century B. C. and the prophetic books not until about 200 B. C. ';
    const adStart =
      'There has been greater agreement as to the probability that the third portion of the Hebrew Bible, the Writings, ';
    const adEnd =
      'did not attain to full canonicity prior to the end of the first century A. D., though it is not clear whether this occurred at the rabbinic Council of Jamnia (A. D. 90).';

    expect(splitTextIntoSentenceChunks(filler + bc + adStart + adEnd, 600, 250)).toEqual([
      filler,
      bc + adStart,
      adEnd,
    ]);
  });

  it('keeps a year with the initials before it', () => {
    const filler = 'The quick brown fox jumps over the lazy dog. '.repeat(11);
    const date =
      'In A. D. 79 Vesuvius buried Pompeii and Herculaneum under ash and pumice, and the towns lay hidden until the eighteenth century.';

    expect(splitTextIntoSentenceChunks(filler + date, 600, 250)).toEqual([filler, date]);
  });

  it('still ends a sentence at an initial followed by a capitalized word', () => {
    expect(splitTextIntoSentenceChunks('It was 200 B. C. Then it ended.', 20, 250)).toEqual([
      'It was 200 B. C. ',
      'Then it ended.',
    ]);
  });
});
