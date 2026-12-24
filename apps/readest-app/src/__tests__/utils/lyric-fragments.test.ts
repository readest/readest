import { describe, expect, it } from 'vitest';
import { buildLyricFragments } from '@/utils/lyricFragments';
import { assignLyricColorKeys, LYRIC_COLOR_KEYS } from '@/utils/lyricColors';
import {
  createRoleCharacter,
  createRoleTable,
  normalizeRoleCharacter,
} from '@/services/tts/roleStore';

const table = () => {
  const t = createRoleTable('Cast', 'book-1');
  t.characters = [createRoleCharacter('林岚', { aliases: ['阿岚'] }), createRoleCharacter('苏棠')];
  return t;
};

describe('buildLyricFragments', () => {
  it('labels rule-detected dialogue and splits a lead-in into its own run', () => {
    const fragments = buildLyricFragments(
      ['门开了。', '林岚说道：“走吧。”'],
      [table()],
      undefined,
      ['0', '1'],
    );
    expect(fragments[0]?.fragments[0]).toMatchObject({
      text: '门开了。',
      isNarration: true,
      speaker: '',
      markName: '0',
    });
    expect(fragments[1]?.fragments).toHaveLength(2);
    expect(fragments[1]?.fragments[0]).toMatchObject({
      text: '林岚说道：',
      isNarration: true,
      speaker: '',
      markName: '1',
    });
    expect(fragments[1]?.fragments[1]).toMatchObject({
      text: '“走吧。”',
      isNarration: false,
      speaker: '林岚',
      markName: '1~1',
    });
  });

  it('splits a wedged attribution tag into narration between two quoted runs', () => {
    const fragments = buildLyricFragments(['“走吧，”林岚说，“等等。”'], [table()], undefined, [
      '2',
    ]);
    expect(fragments[0]?.fragments.map((part) => [part.text, part.speaker, part.markName])).toEqual(
      [
        ['“走吧，”', '林岚', '2'],
        ['林岚说，', '', '2~1'],
        ['“等等。”', '林岚', '2~2'],
      ],
    );
    // The second quoted run follows narration, so it gets a full label again.
    expect(fragments[0]?.fragments.map((part) => part.continuation)).toEqual([false, false, false]);
  });

  it('assigns split mark names under a line whose mark name repeats across blocks', () => {
    const fragments = buildLyricFragments(
      ['门开了。', '林岚说道：“走吧。”'],
      [table()],
      undefined,
      ['0', '0'],
    );
    expect(fragments.map((line) => line.fragments.map((part) => part.markName))).toEqual([
      ['0'],
      ['0', '0~1'],
    ]);
  });

  it('keeps later lines aligned when a punctuation-only line yields no mark', () => {
    const fragments = buildLyricFragments(
      ['门开了。', '***', '林岚说道：“走吧。”'],
      [table()],
      undefined,
      ['0', '1', '2'],
    );
    expect(fragments[1]?.fragments[0]).toMatchObject({
      text: '***',
      isNarration: true,
      markName: '1',
    });
    expect(fragments[2]?.fragments.map((part) => [part.text, part.markName])).toEqual([
      ['林岚说道：', '2'],
      ['“走吧。”', '2~1'],
    ]);
  });

  it('prefers manual and AI answers over rule detection on the run they cover', () => {
    const t = table();
    const speakerMap = {
      savedAt: 1,
      blocks: [{ core: '走吧。', speaker: '林岚' }],
      manual: { '走吧。': '苏棠' },
    };
    const fragments = buildLyricFragments(['“走吧。”'], [t], speakerMap);
    expect(fragments[0]?.fragments[0]).toMatchObject({
      speaker: '苏棠',
      roleId: t.characters[1]!.id,
      isNarration: false,
    });
    const split = buildLyricFragments(['林岚说道：“走吧。”'], [t], speakerMap);
    expect(split[0]?.fragments.map((part) => part.speaker)).toEqual(['', '苏棠']);
  });

  it('marks a null manual answer as narration', () => {
    const speakerMap = {
      savedAt: 1,
      blocks: [{ core: '走吧。', speaker: '林岚' }],
      manual: { '走吧。': null },
    };
    const fragments = buildLyricFragments(['林岚说道：“走吧。”'], [table()], speakerMap);
    expect(fragments[0]?.fragments).toHaveLength(2);
    expect(fragments[0]?.fragments.every((part) => part.isNarration && !part.speaker)).toBe(true);
  });

  it('collapses repeated speakers into a continuation in reading order', () => {
    const speakerMap = {
      savedAt: 1,
      blocks: [
        { core: '走吧。', speaker: '林岚' },
        { core: '等等。', speaker: '林岚' },
        { core: '好。', speaker: '苏棠' },
      ],
    };
    const fragments = buildLyricFragments(
      ['“走吧。”', '“等等。”', '“好。”'],
      [table()],
      speakerMap,
    );
    expect(fragments.map((line) => line.fragments[0]?.continuation)).toEqual([false, true, false]);
  });
});

describe('assignLyricColorKeys', () => {
  it('keeps a valid colour through character normalization', () => {
    expect(normalizeRoleCharacter({ name: '林岚', color: 'blue' })?.color).toBe('blue');
    expect(normalizeRoleCharacter({ name: '林岚', color: 'bogus' })?.color).toBeUndefined();
  });

  it('keeps existing valid colours and fills only empty characters', () => {
    const characters: { id: string; color?: string }[] = [
      { id: 'a', color: 'blue' },
      { id: 'b' },
      { id: 'c', color: 'not-a-colour' },
      { id: 'd' },
    ];
    const patch = assignLyricColorKeys(characters);
    expect(patch['a']).toBeUndefined();
    expect(patch['b']).toBeTruthy();
    expect(patch['c']).toBeTruthy();
    expect(patch['d']).toBeTruthy();
    const assigned = Object.values(patch);
    expect(new Set(assigned).size).toBe(assigned.length);
    expect(assigned).not.toContain('blue');
  });

  it('wraps around the palette once every key is in use', () => {
    const characters: { id: string; color?: string }[] = LYRIC_COLOR_KEYS.map((color, index) => ({
      id: `c${index}`,
      color,
    }));
    characters.push({ id: 'extra', color: '' });
    const patch = assignLyricColorKeys(characters);
    expect(Object.keys(patch)).toEqual(['extra']);
    expect(LYRIC_COLOR_KEYS).toContain(patch['extra']);
  });
});
