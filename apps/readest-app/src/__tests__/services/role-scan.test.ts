import { describe, expect, it } from 'vitest';
import {
  chunkParagraphs,
  mergeSpeakerBlocks,
  quoteBlocksOf,
  reviewSpeakerOptions,
} from '@/services/tts/roleScan';
import { normalizeRoleTable } from '@/services/tts/roleStore';

describe('roleScan helpers', () => {
  it('merges speaker blocks by quote core, newest answer winning', () => {
    expect(
      mergeSpeakerBlocks(
        [
          { core: '前情提要。', speaker: '林岚' },
          { core: '我来了。', speaker: null },
        ],
        [
          { core: '前情提要。', speaker: '苏棠' },
          { core: '当心。', speaker: '程野' },
        ],
      ),
    ).toEqual([
      { core: '前情提要。', speaker: '苏棠' },
      { core: '我来了。', speaker: null },
      { core: '当心。', speaker: '程野' },
    ]);
  });

  it('splits paragraphs into bounded chunks', () => {
    expect(chunkParagraphs(['a', 'b', 'c', 'd', 'e'], 2)).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
  });

  it('collects unique character names and aliases for the review picker', () => {
    expect(
      reviewSpeakerOptions([
        { characters: [{ name: '林岚', aliases: ['岚哥'] }] },
        { characters: [{ name: '林岚', aliases: ['小岚'] }] },
      ]),
    ).toEqual(['林岚', '岚哥', '小岚']);
  });

  it('extracts quoted runs in reading order', () => {
    expect(quoteBlocksOf(['林岚说道：“走吧。”', '“小心。”'])).toMatchObject([
      { core: '走吧。', paragraphIndex: 0 },
      { core: '小心。', paragraphIndex: 1 },
    ]);
  });
});

describe('manual speaker map persistence', () => {
  it('keeps manual-only corrections when reloading a table without AI blocks', () => {
    const table = normalizeRoleTable({
      id: 't1',
      title: 'Cast',
      characters: [],
      speakerMap: { savedAt: 5, blocks: [], manual: { '走吧。': null, '小心。': '林岚' } },
    });
    expect(table?.speakerMap).toEqual({
      savedAt: 5,
      blocks: [],
      manual: { '走吧。': null, '小心。': '林岚' },
    });
  });

  it('drops a speaker map that holds neither answers nor corrections', () => {
    const table = normalizeRoleTable({
      id: 't2',
      title: 'Cast',
      characters: [],
      speakerMap: { savedAt: 1, blocks: [] },
    });
    expect(table?.speakerMap).toBeUndefined();
  });
});
