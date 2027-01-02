// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { planGlosses, type PlanOptions } from '@/services/wordlens/planner';
import { GlossIndex } from '@/services/wordlens/glossIndex';
import { getRankCutoff } from '@/services/wordlens/difficulty';
import type { GlossSource, GlossEntry, GlossIndexData } from '@/services/wordlens/types';
import zhEnFixture from '../../fixtures/wordlens/zh-en.fixture.json';

const source: GlossSource = {
  lookup(word) {
    const table: Record<string, GlossEntry> = {
      cryptic: { rank: 18000, gloss: '晦涩的' },
      running: { rank: 312, gloss: '跑' },
      the: { rank: 1, gloss: '这' },
      斟酌: { rank: 9000, gloss: 'to consider' },
    };
    return table[word.toLowerCase()] ?? table[word] ?? null;
  },
};

describe('planGlosses (English)', () => {
  it('glosses words at/above the cutoff with correct offsets', () => {
    const text = 'A cryptic note.';
    const occ = planGlosses(text, source, { sourceLang: 'en', rankCutoff: 7000 });
    expect(occ).toEqual([{ start: 2, end: 9, word: 'cryptic', gloss: '晦涩的' }]);
    expect(text.slice(2, 9)).toBe('cryptic');
  });
  it('skips words below the cutoff', () => {
    const occ = planGlosses('the cryptic', source, { sourceLang: 'en', rankCutoff: 7000 });
    expect(occ.map((o) => o.word)).toEqual(['cryptic']);
  });
  it('respects the per-call occurrence cap', () => {
    const occ = planGlosses('cryptic cryptic cryptic', source, {
      sourceLang: 'en',
      rankCutoff: 7000,
      maxOccurrences: 2,
    });
    expect(occ).toHaveLength(2);
  });
});

// "Harry" and "Potter" are a verb and a craftsman in the word list (#10320).
describe('planGlosses on names in an English book', () => {
  const names = GlossIndex.fromData({
    meta: { source: 'en', target: 'zh', metric: 'rank', version: 1, count: 3 },
    entries: {
      harry: { r: 9000, g: '掠夺' },
      potter: { r: 9000, g: '陶工' },
      immense: { r: 9000, g: '极广大的' },
    },
    inflections: { potters: 'potter' },
  });
  const hinted = (text: string, opts: Partial<PlanOptions> = {}) =>
    planGlosses(text, names, { sourceLang: 'en', rankCutoff: 4000, ...opts }).map((o) => o.word);

  it('gives a name no hint', () => {
    expect(hinted('That was Harry Potter. Harry ran. “Potter!” The Potters left.')).toEqual([]);
  });

  it('knows a name by its possessive, and in capitals', () => {
    expect(hinted('HARRY POTTER\nIt was Harry’s. Then Harry saw Potter’s owl.')).toEqual([]);
  });

  it('hints a word that is also written small in the chapter', () => {
    expect(hinted('The Potter was a potter.')).toEqual(['Potter', 'potter']);
  });

  it.each([
    ['a sentence', 'They ran. Immense crowds came.'],
    ['a quoted sentence', 'He said, “Immense crowds came.”'],
    ['the sentence after a quoted one', '“Run!” Immense crowds came.'],
    ['a line', 'So they ran away\nImmense crowds came'],
  ])('hints a word that only starts %s', (_name, text) => {
    expect(hinted(text)).toEqual(['Immense']);
  });

  it('hints a word in a heading in capitals', () => {
    expect(hinted('THE IMMENSE CROWD\nThey ran.')).toEqual(['IMMENSE']);
  });

  it('hints a name the reader is learning', () => {
    const vocabulary = { learning: new Map([['potter', undefined]]), mastered: new Set<string>() };
    expect(hinted('That was Harry Potter.', { vocabulary })).toEqual(['Potter']);
  });

  // German writes every noun with a capital.
  it('leaves other languages alone', () => {
    expect(hinted('Das war Harry Potter.', { sourceLang: 'de' })).toEqual(['Harry', 'Potter']);
  });
});

describe('planGlosses (Chinese)', () => {
  it('uses the injected segmenter and locates segments by cursor', () => {
    const text = '请你斟酌一下';
    const cutZh = (t: string) => ['请', '你', '斟酌', '一下'].filter((w) => t.includes(w));
    const occ = planGlosses(text, source, {
      sourceLang: 'zh',
      rankCutoff: 7000,
      cutZh,
    });
    expect(occ).toEqual([{ start: 2, end: 4, word: '斟酌', gloss: 'to consider' }]);
    expect(text.slice(2, 4)).toBe('斟酌');
  });
});

describe('planGlosses derivational reduction (English source)', () => {
  // A derived word inherits its base's (lower) rank when the base exists and
  // their glosses share meaning — so it drops below the cutoff and isn't hinted.
  const derv: GlossSource = {
    lookup(word) {
      const table: Record<string, GlossEntry> = {
        lazily: { rank: 16150, gloss: '懒洋洋地' },
        lazy: { rank: 6238, gloss: '懒惰的, 怠惰的' },
        // hardly is artificially rare here to prove the gloss-overlap gate (not rank) keeps it.
        hardly: { rank: 16000, gloss: '几乎不' },
        hard: { rank: 438, gloss: '坚硬的, 硬的' },
        ahem: { rank: 24471, gloss: 'interj. 呃哼' },
      };
      return table[word.toLowerCase()] ?? null;
    },
  };
  const cutoff = 14000; // ~C1

  it('suppresses a transparent derivation whose base is known (lazily ⇐ lazy)', () => {
    expect(planGlosses('lazily', derv, { sourceLang: 'en', rankCutoff: cutoff })).toEqual([]);
  });

  it('keeps a drifted derivation even when its base is common (hardly ≠ hard)', () => {
    const occ = planGlosses('hardly', derv, { sourceLang: 'en', rankCutoff: cutoff });
    expect(occ.map((o) => o.word)).toEqual(['hardly']);
  });

  it('cleans the displayed gloss (strips interj., keeps first sense)', () => {
    const occ = planGlosses('ahem', derv, { sourceLang: 'en', rankCutoff: cutoff });
    expect(occ[0]?.gloss).toBe('呃哼');
  });

  it('suppresses a derivation whose definition mentions the base word (thickly ⇐ thick)', () => {
    // en-en: glosses are definitions, so the base/derived glosses rarely share a word —
    // but "thickly"'s definition literally contains "thick", a transparent derivation.
    const enen: GlossSource = {
      lookup(word) {
        const table: Record<string, GlossEntry> = {
          thickly: { rank: 15000, gloss: 'in a thick manner' },
          thick: { rank: 1000, gloss: 'of great width' },
        };
        return table[word.toLowerCase()] ?? null;
      },
    };
    expect(
      planGlosses('thickly', enen, { sourceLang: 'en', rankCutoff: cutoff, monolingual: true }),
    ).toEqual([]);
  });
});

describe('planGlosses against a zh-en fixture', () => {
  // Decoupled from the shipping data/wordlens/zh-en.json: the committed pack is
  // (re)generated from real corpora, so the test owns its ranks via a fixture.
  const data = zhEnFixture as GlossIndexData;
  const index = GlossIndex.fromData(data);

  // A real headword from the committed starter set + its rank.
  const word = '斟酌';
  const entry = data.entries[word]!;
  // Stub segmenter that segments the starter word out of the sentence.
  const cutZh = (t: string) => ['请', '你', word, '一下'].filter((w) => t.includes(w));
  const text = `请你${word}一下`;

  it('glosses the fixture word at a beginner level (A1 => most hints, low cutoff)', () => {
    const occ = planGlosses(text, index, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 1), // A1
      cutZh,
    });
    expect(occ.map((o) => o.word)).toContain(word);
    expect(occ.find((o) => o.word === word)?.gloss).toBe(entry.g);
  });

  it('does NOT gloss it at an advanced level (C2 => fewest hints, high cutoff)', () => {
    const cutoff = getRankCutoff('zh', 6); // C2
    // Guard: the fixture word must sit below the C2 cutoff for this to be meaningful.
    expect(entry.r).toBeLessThan(cutoff);
    const occ = planGlosses(text, index, { sourceLang: 'zh', rankCutoff: cutoff, cutZh });
    expect(occ.map((o) => o.word)).not.toContain(word);
  });
});

describe('planGlosses vocabulary marks (#6613)', () => {
  // A pack-like source with an inflection table: running/ran → run.
  const withLemma: GlossSource = {
    lookup: (word) =>
      source.lookup(word) ?? (word.toLowerCase() === 'run' ? { rank: 500, gloss: '跑' } : null),
    lemma: (word) => {
      const w = word.toLowerCase();
      if (w === 'running' || w === 'ran') return 'run';
      return source.lookup(w) || w === 'run' ? w : null;
    },
  };
  const opts = (vocabulary: {
    learning?: [string, string | undefined][];
    mastered?: string[];
  }) => ({
    sourceLang: 'en',
    rankCutoff: 7000,
    vocabulary: {
      learning: new Map(vocabulary.learning ?? []),
      mastered: new Set(vocabulary.mastered ?? []),
    },
  });

  it('hints a grouped Learning word whatever its other forms are marked', () => {
    const plan = (learning: string, mastered: string, grouped: string[]) => {
      const { vocabulary, ...rest } = opts({
        learning: [[learning, 'move quickly']],
        mastered: [mastered],
      });
      return planGlosses('run and running', withLemma, {
        ...rest,
        vocabulary: { ...vocabulary, grouped: new Set(grouped) },
      }).map((o) => [o.word, o.gloss]);
    };
    expect(plan('running', 'run', ['running'])).toEqual([['running', 'move quickly']]);
    expect(plan('run', 'running', ['run'])).toEqual([['run', 'move quickly']]);
    // Outside a group a mastered form still speaks for the others.
    expect(plan('running', 'run', [])).toEqual([]);
  });

  it('hints a Learning word the pack ranks as easy, with the pack gloss', () => {
    const occ = planGlosses('the cryptic', withLemma, opts({ learning: [['the', undefined]] }));
    expect(occ.map((o) => [o.word, o.gloss])).toEqual([
      ['the', '这'],
      ['cryptic', '晦涩的'],
    ]);
  });

  it('hints a Learning word missing from the pack with its saved hint', () => {
    const occ = planGlosses('Captain Nemo', withLemma, opts({ learning: [['nemo', '尼莫']] }));
    expect(occ).toEqual([{ start: 8, end: 12, word: 'Nemo', gloss: '尼莫' }]);
  });

  it('skips a Learning word with neither a saved hint nor a pack entry', () => {
    expect(
      planGlosses('Captain Nemo', withLemma, opts({ learning: [['nemo', undefined]] })),
    ).toEqual([]);
  });

  it('prefers the saved hint over the pack gloss', () => {
    const occ = planGlosses('cryptic', withLemma, opts({ learning: [['cryptic', '神秘']] }));
    expect(occ[0]!.gloss).toBe('神秘');
  });

  it('shows a typed hint as written, only shortened to the display cap', () => {
    const occ = planGlosses(
      'cryptic',
      withLemma,
      opts({ learning: [['cryptic', 'odd, unclear / vague']] }),
    );
    expect(occ[0]!.gloss).toBe('odd, unclear / vague');
  });

  it('never hints a Mastered word', () => {
    expect(planGlosses('A cryptic note.', withLemma, opts({ mastered: ['cryptic'] }))).toEqual([]);
  });

  it('matches inflections both ways through the pack lemma table', () => {
    const learnRun = opts({ learning: [['run', undefined]] });
    expect(planGlosses('He ran.', withLemma, learnRun).map((o) => o.word)).toEqual(['ran']);
    const masterRunning = opts({ mastered: ['running'] });
    masterRunning.rankCutoff = 100; // the pack would hint run/ran at this level
    expect(planGlosses('run ran running', withLemma, masterRunning)).toEqual([]);
  });

  it('looks up no lemmas when both lists are empty (#9728)', () => {
    const lemma = vi.fn(withLemma.lemma!);
    const occ = planGlosses('the cryptic note', { ...withLemma, lemma }, opts({}));
    expect(occ.map((o) => o.word)).toEqual(['cryptic']);
    expect(lemma).not.toHaveBeenCalled();
  });

  it('counts Learning words toward the occurrence cap', () => {
    const o = { ...opts({ learning: [['the', undefined]] }), maxOccurrences: 2 };
    expect(planGlosses('the the the', withLemma, o)).toHaveLength(2);
  });

  describe('in a book with soft hyphens inside its words', () => {
    const text = 'A cryp\u00ADtic ice cre\u00ADam\u00AD';
    // `tic` is a word too, but not one in this text.
    const withTic: GlossSource = {
      ...withLemma,
      lookup: (word) => (word === 'tic' ? { rank: 9000, gloss: '抽搐' } : withLemma.lookup(word)),
    };
    const plan = (vocabulary: Parameters<typeof opts>[0]) =>
      planGlosses(text, withTic, opts(vocabulary)).map((o) => {
        expect(o.word).toBe(text.slice(o.start, o.end));
        return [o.word, o.gloss];
      });

    it('hints the whole word, not a part of it', () => {
      expect(plan({})).toEqual([['cryp\u00ADtic', '晦涩的']]);
    });

    it('hints a Learning phrase', () => {
      expect(plan({ learning: [['ice cream', '冰淇淋']] })).toEqual([
        ['cryp\u00ADtic', '晦涩的'],
        ['ice cre\u00ADam', '冰淇淋'],
      ]);
    });

    it.each(['cryptic', 'cryp\u00ADtic'])('knows a word saved as %j', (word) => {
      expect(plan({ mastered: [word] })).toEqual([]);
      expect(plan({ learning: [[word, '神秘']] })).toEqual([['cryp\u00ADtic', '神秘']]);
    });
  });

  it('hints a Learning phrase as one occurrence with its saved hint (#7325)', () => {
    const text = 'The matter is decreed, Divine aid is at hand.';
    const occ = planGlosses(text, withLemma, opts({ learning: [['matter is decreed', 'test']] }));
    expect(occ).toEqual([{ start: 4, end: 21, word: 'matter is decreed', gloss: 'test' }]);
  });

  it('matches a Learning phrase across case, line breaks and curly apostrophes', () => {
    const text = "It's the Captain’s\n    log today.";
    const occ = planGlosses(text, withLemma, opts({ learning: [["captain's log", '航海日志']] }));
    expect(occ.map((o) => o.word)).toEqual(['Captain’s\n    log']);
  });

  it('matches a Learning phrase only on word boundaries', () => {
    const learn = opts({ learning: [['matter is decreed', 'test']] });
    expect(planGlosses('No smatter is decreed.', withLemma, learn)).toEqual([]);
    expect(planGlosses('The matter is decreedly so.', withLemma, learn)).toEqual([]);
  });

  it('gives the words inside a hinted phrase no hint of their own', () => {
    const occ = planGlosses(
      'A cryptic note, a cryptic one.',
      withLemma,
      opts({ learning: [['cryptic note', '密信']] }),
    );
    expect(occ.map((o) => [o.word, o.gloss])).toEqual([
      ['cryptic note', '密信'],
      ['cryptic', '晦涩的'],
    ]);
  });

  it('keeps the earliest hints in text order when the cap is hit', () => {
    const o = { ...opts({ learning: [['cryptic note', '密信']] }), maxOccurrences: 1 };
    expect(planGlosses('cryptic cryptic note', withLemma, o)).toEqual([
      { start: 0, end: 7, word: 'cryptic', gloss: '晦涩的' },
    ]);
  });

  it('drops a phrase the page cannot draw and keeps its words hinted', () => {
    const o = { ...opts({ learning: [['cryptic note', '密信']] }), canRender: () => false };
    expect(planGlosses('a cryptic note', withLemma, o).map((x) => x.word)).toEqual(['cryptic']);
  });

  it('matches a phrase only on whole tokens, hyphens and apostrophes included', () => {
    const learn = opts({ learning: [['ice cream', '冰淇淋']] });
    expect(planGlosses('an ice cream-maker', withLemma, learn)).toEqual([]);
    expect(planGlosses('de-ice cream', withLemma, learn)).toEqual([]);
    expect(planGlosses('an ice cream.', withLemma, learn).map((o) => o.word)).toEqual([
      'ice cream',
    ]);
  });

  it('tries an overlapping match after one the page cannot draw', () => {
    const o = { ...opts({ learning: [['go go', 'x']] }), canRender: (s: number) => s !== 0 };
    expect(planGlosses('go go go', withLemma, o).map((x) => [x.start, x.end])).toEqual([[3, 8]]);
  });

  it('matches a phrase before a closing quote', () => {
    const learn = opts({ learning: [['ice cream', '冰淇淋']] });
    expect(planGlosses("she said 'ice cream'.", withLemma, learn).map((o) => o.word)).toEqual([
      'ice cream',
    ]);
    expect(planGlosses('‘ice cream’', withLemma, learn).map((o) => o.word)).toEqual(['ice cream']);
  });

  it('moves past a rejected match that starts outside the BMP', () => {
    const o = { ...opts({ learning: [['𐐀 hello', 'x']] }), canRender: () => false };
    expect(planGlosses('𐐀 hello', withLemma, o)).toEqual([]);
  });

  it('hints back-to-back Learning phrases separated by one space', () => {
    const occ = planGlosses(
      'matter is decreed matter is decreed',
      withLemma,
      opts({ learning: [['matter is decreed', 'x']] }),
    );
    expect(occ.map((o) => [o.start, o.end])).toEqual([
      [0, 17],
      [18, 35],
    ]);
  });

  it('hints a Chinese Learning phrase the segmenter splits', () => {
    const cut = (t: string) =>
      t === '斟酌了' ? ['斟酌', '了'] : ['他', '再三', '斟酌', '了', '一下'];
    const occ = planGlosses('他再三斟酌了一下', withLemma, {
      ...opts({ learning: [['斟酌了', 'weighed']] }),
      sourceLang: 'zh',
      cutZh: cut,
    });
    expect(occ).toEqual([{ start: 3, end: 6, word: '斟酌了', gloss: 'weighed' }]);
  });
});
