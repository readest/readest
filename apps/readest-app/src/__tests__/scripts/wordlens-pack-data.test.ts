// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WordLensManifest } from '@/services/wordlens/glossPacks';
import type { GlossIndexData } from '@/services/wordlens/types';

// Validates the lemmatization in the COMMITTED Word Lens pack data (not just the
// build functions). Every English-source pack runs through build-time lemmatization
// — buildEnPack for en-en/en-zh, buildPack reusing en-en's table for en-X — so the
// shipped JSON must satisfy the inflection invariants below. Regenerate with
// `node scripts/build-wordlens-data.mjs ...` if these fail after a data refresh.

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../data/wordlens');
const load = (pair: string): GlossIndexData =>
  JSON.parse(readFileSync(resolve(DATA_DIR, `${pair}.json`), 'utf8')) as GlossIndexData;

const EN_SOURCE_PAIRS = [
  'en-en',
  'en-zh',
  'en-de',
  'en-es',
  'en-fr',
  'en-it',
  'en-pt',
  'en-ru',
  'en-vi',
  'en-hu',
  'en-ar',
  'en-ja',
  'en-pl',
  'en-tr',
  'en-nl',
] as const;

describe('Word Lens pack data — lemmatization invariants', () => {
  for (const pair of EN_SOURCE_PAIRS) {
    describe(pair, () => {
      const { entries, inflections } = load(pair);

      it('resolves every inflection to a present lemma entry (no dangling pointer)', () => {
        const dangling = Object.entries(inflections).filter(([, lemma]) => !entries[lemma]);
        expect(dangling).toEqual([]);
      });

      it('never keeps an inflected form as a standalone entry (it resolves to its lemma)', () => {
        const leaked = Object.keys(inflections).filter((form) => entries[form]);
        expect(leaked).toEqual([]);
      });

      it('has no inflection chains (every lemma is terminal)', () => {
        const chained = Object.keys(inflections).filter((form) => inflections[inflections[form]!]);
        expect(chained).toEqual([]);
      });

      it('lemmatizes the transparent derivation thickly → thick (gated by lemma rank)', () => {
        expect(inflections['thickly']).toBe('thick');
        expect(entries['thickly']).toBeUndefined();
        expect(entries['thick']).toBeDefined();
      });

      it('maps no word to the base a negative prefix or -less was peeled from (illegal ⇏ legal)', () => {
        // A form shows its lemma's gloss, so these read as the opposite word.
        const peeled = Object.entries(inflections).filter(
          ([form, lemma]) =>
            ['un', 'in', 'im', 'ir', 'il'].some((p) => form.startsWith(p + lemma)) ||
            (form.startsWith(lemma) && form.slice(lemma.length).startsWith('less')),
        );
        expect(peeled).toEqual([]);
      });
    });
  }

  it('glosses the word, not an acronym spelled the same (pace ⇏ PACE)', () => {
    // PACE = the Parliamentary Assembly of the Council of Europe.
    const cases = [
      ['en-it', /^(ritmo|passo)/, /Assemblea|APCE/],
      ['en-es', /^(paso|ritmo)/, /Asemblea/],
      ['en-de', /Tempo|Schritt/, /Versammlung/],
      ['en-ru', /^(шаг|темп)/, /ПАСЕ/],
    ] as const;
    for (const [pair, word, acronym] of cases) {
      const gloss = load(pair).entries['pace']?.g;
      expect(gloss).toMatch(word);
      expect(gloss).not.toMatch(acronym);
    }
  });

  it('glosses an inflected form by its lemma over a weak own headword (tears → tear)', () => {
    const { entries, inflections } = load('en-it');
    const gloss = (w: string) => entries[w]?.g ?? entries[inflections[w] ?? '']?.g;
    expect(gloss('tears')).toMatch(/^lacrima/);
    expect(gloss('legs')).toMatch(/^gamba/);
    expect(gloss('arms')).toMatch(/^braccio/);
  });

  it('keeps a derived word’s own gloss over its base’s (nicely ⇏ Nice, poorly ⇏ poor)', () => {
    expect(load('en-it').entries['nicely']?.g).toMatch(/^bellamente/);
    expect(load('en-es').entries['poorly']?.g).toMatch(/^mal/);
    expect(load('en-fr').entries['privately']?.g).toMatch(/^en privé/);
    expect(load('en-nl').entries['likely']?.g).toMatch(/^waarschijnlijk/);
    expect(load('en-pl').entries['backwards']?.g).toMatch(/^do tyłu/);
  });

  // Target-only languages: shipped as en→X, deliberately absent as X→en. vi needs a
  // segmenter (its words carry spaces inside them); hu is agglutinative, so its surface
  // forms would need a lemmatizer we have no list for; ar book text is unvocalized and
  // carries clitics (و/ال/ب), so it needs a morphological analyzer before X→en.
  it.each([['vi'], ['hu'], ['ar']])('ships en→%s but not %s→en', (lang) => {
    const manifest = JSON.parse(readFileSync(resolve(DATA_DIR, 'manifest.json'), 'utf8')) as {
      packs: { pair: string }[];
    };
    const pairs = manifest.packs.map((p) => p.pair);
    expect(pairs).toContain(`en-${lang}`);
    expect(pairs).not.toContain(`${lang}-en`);
  });

  it('ships a discoverable Italian pack with Italian glosses for English books', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(DATA_DIR, 'manifest.json'), 'utf8'),
    ) as WordLensManifest;
    expect(manifest.packs).toContainEqual(
      expect.objectContaining({ pair: 'en-it', source: 'en', target: 'it', file: 'en-it.json' }),
    );
    const { entries, inflections } = load('en-it');
    expect(inflections['thickly']).toBe('thick');
    expect(JSON.stringify(entries['thick'])).toMatch(/spesso|grosso|denso/);
  });

  it.each([
    ['ja', /厚い/, /^涙/, /^違法/],
    ['pl', /gruby|gęsty/, /^łza/, /^nielegalny/],
    ['tr', /kalın/, /^gözyaşı/, /^yasa dışı/],
    ['nl', /dik/, /^traan/, /^illegaal/],
  ] as const)('ships a discoverable en→%s pack with glosses in that language', (lang, thick, tears, illegal) => {
    const manifest = JSON.parse(
      readFileSync(resolve(DATA_DIR, 'manifest.json'), 'utf8'),
    ) as WordLensManifest;
    expect(manifest.packs).toContainEqual(
      expect.objectContaining({
        pair: `en-${lang}`,
        source: 'en',
        target: lang,
        file: `en-${lang}.json`,
      }),
    );
    const { entries, inflections } = load(`en-${lang}`);
    const gloss = (w: string) => entries[w]?.g ?? entries[inflections[w] ?? '']?.g;
    expect(inflections['thickly']).toBe('thick');
    expect(gloss('thick')).toMatch(thick);
    expect(gloss('tears')).toMatch(tears);
    expect(gloss('illegal')).toMatch(illegal);
  });

  it('keeps the common noun "number" (not dropped as the comparative of "numb")', () => {
    for (const pair of ['en-en', 'en-zh'] as const) {
      const { entries, inflections } = load(pair);
      expect(entries['number']).toBeDefined();
      expect(inflections['number']).toBeUndefined(); // not treated as an inflection
      expect(inflections['numbers']).toBe('number'); // its plural resolves to it
    }
  });

  it('glosses insufferable by its own entry, not by suffer', () => {
    for (const pair of ['en-en', 'en-zh'] as const) {
      const { entries, inflections } = load(pair);
      expect(inflections['insufferable']).toBeUndefined();
      expect(entries['insufferable']).toBeDefined();
    }
  });

  it('never links a word to an unrelated one (bored ⇏ bear, harness ⇏ hay, forward ⇏ for)', () => {
    const wrong = {
      bored: 'bear',
      wounded: 'wind',
      founded: 'find',
      roses: 'rise',
      strangers: 'strange',
      harness: 'hay',
      chilly: 'chile',
      only: 'one',
      forward: 'for',
      portable: 'port',
    };
    for (const pair of EN_SOURCE_PAIRS) {
      const { inflections } = load(pair);
      for (const [word, other] of Object.entries(wrong)) expect(inflections[word]).not.toBe(other);
    }
    const zh = load('en-zh');
    expect(zh.entries['bored']?.g).toMatch(/^无聊/);
    expect(zh.inflections['harnessed']).toBe('harness');
  });

  it('shows no Wiktionary link markup in any gloss (cash ⇏ "[[наличный")', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(DATA_DIR, 'manifest.json'), 'utf8'),
    ) as WordLensManifest;
    for (const { pair } of manifest.packs) {
      const marked = Object.entries(load(pair).entries).filter(([, e]) => /\[\[|\]\]/.test(e.g));
      expect(marked.map(([w]) => `${pair}:${w}`)).toEqual([]);
    }
    expect(load('en-ru').entries['cash']?.g).toBe('нал；нали́чные де́ньги');
  });

  it('never glosses a negated word with its base’s meaning (unbelievable ⇏ 信じる)', () => {
    const ja = load('en-ja');
    for (const word of [
      'unbelievable',
      'unimportant',
      'unforgivable',
      'inconsiderate',
      'undesirable',
    ]) {
      expect(ja.entries[word]).toBeUndefined();
    }
    expect(ja.entries['inaudible']?.g).toBe('不可聴；静か');
    expect(load('en-fr').entries['unarmed']).toBeUndefined(); // was "arme；armé"
  });
});
