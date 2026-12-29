import { describe, expect, it } from 'vitest';
import { findMatches } from '@/services/dictionaries/findMatches';

describe('findMatches', () => {
  it('leaves out the words that only take the same place in the index', async () => {
    const { compare } = new Intl.Collator('en', { ignorePunctuation: true, sensitivity: 'base' });
    const keys = ['cab', 'café', 'Cafe', 'cafe', 'ca-fe', 'cage'];
    const found = await findMatches('cafe', keys.length, (i) => keys[i]!, compare);
    expect(found.map((i) => keys[i])).toEqual(['cafe', 'Cafe']);
  });
});
