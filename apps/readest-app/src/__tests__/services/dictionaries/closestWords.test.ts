import { describe, expect, it } from 'vitest';
import { closestWords } from '@/services/dictionaries/closestWords';

describe('closestWords', () => {
  it('offers the words a derivative without an entry comes from', () => {
    const near = [
      'dispensary',
      'disperse',
      'disperse phase',
      'dispersion',
      'dispersion coefficient',
      'displace',
    ];
    expect(closestWords('dispersive', near)).toEqual(['disperse', 'dispersion']);
  });

  it('puts the closest spelling first', () => {
    expect(closestWords('happyness', ['happen', 'happily', 'happiness', 'happy'])[0]).toBe(
      'happiness',
    );
  });

  it('offers an expression in its usual form', () => {
    expect(closestWords('takes offs', ['take', 'take off', 'take on', 'takeoff'])[0]).toBe(
      'take off',
    );
  });

  it('offers a word that differs in its accents or its spaces and hyphens', () => {
    expect(closestWords('cafe', ['cab', 'café'])).toEqual(['café']);
    expect(closestWords('lookup', ['look-up', 'looker'])[0]).toBe('look-up');
  });

  it('ignores case', () => {
    expect(closestWords('Dispersive', ['disperse'])).toEqual(['disperse']);
    expect(closestWords('polishs', ['Polish', 'polish'])).toEqual(['Polish']);
  });

  it('leaves out the word itself, which was just looked up', () => {
    expect(closestWords('voit', ['Voit', 'voix'])).toEqual(['voix']);
  });

  it('offers eight words at most', () => {
    const near = Array.from('abcdefghijkl', (c) => `dispers${c}`);
    expect(closestWords('dispers', near)).toHaveLength(8);
  });

  it('offers nothing for a passage', () => {
    expect(closestWords('dispersive '.repeat(400), ['disperse', 'dispersion'])).toEqual([]);
  });
});
