import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AISettings } from '@/services/ai/types';

const { generateTextMock } = vi.hoisted(() => ({ generateTextMock: vi.fn() }));
vi.mock('ai', () => ({ generateText: generateTextMock }));
vi.mock('@/services/ai/providers', () => ({
  getAIProvider: () => ({ getModel: () => ({ id: 'mock-model' }) }),
}));

import {
  aiCreateCast,
  aiDetectSpeakers,
  mergeSpeakerBlocks,
  parseCastAnswer,
  parseSpeakerAnswer,
  quoteBlocksOf,
} from '@/services/tts/roleAiCore';

const aiSettings = { enabled: true, provider: 'ollama' } as AISettings;

beforeEach(() => generateTextMock.mockReset());

describe('roleAiCore parsers', () => {
  it('parses a JSON cast reply and drops invalid entries', () => {
    const cast = parseCastAnswer(
      'Here is the cast:\n[{"name":"林岚","aliases":["岚哥"],"gender":"male"},{"name":"苏棠","gender":"female"},{"name":""}]',
    );
    expect(cast).toEqual([
      { name: '林岚', aliases: ['岚哥'], gender: 'male' },
      { name: '苏棠', aliases: [], gender: 'female' },
    ]);
  });

  it('falls back to a line-based cast reply', () => {
    expect(parseCastAnswer('林岚 | 岚哥, 小岚 | male\n苏棠 | 苏棠月 | female')).toEqual([
      { name: '林岚', aliases: ['岚哥', '小岚'], gender: 'male' },
      { name: '苏棠', aliases: ['苏棠月'], gender: 'female' },
    ]);
  });

  it('parses speaker answers as JSON or lines, mapping null to narration', () => {
    expect(parseSpeakerAnswer('["林岚", null, "苏棠"]', 3)).toEqual(['林岚', null, '苏棠']);
    expect(parseSpeakerAnswer('林岚\n-\n苏棠', 3)).toEqual(['林岚', null, '苏棠']);
    expect(parseSpeakerAnswer('["林岚"]', 3)).toEqual(['林岚', null, null]);
  });

  it('extracts quoted blocks in reading order', () => {
    expect(
      quoteBlocksOf(['林岚说道：“走吧。”', '“我来了。”苏棠答道，随后低声说：“小心。”']),
    ).toMatchObject([
      { core: '走吧。', paragraphIndex: 0 },
      { core: '我来了。', paragraphIndex: 1 },
      { core: '小心。', paragraphIndex: 1 },
    ]);
  });

  it('keeps stored answers for other sections when folding a fresh pass', () => {
    const merged = mergeSpeakerBlocks(
      [
        { core: '前情提要。', speaker: '林岚' },
        { core: '走吧。', speaker: '苏棠' },
      ],
      [{ core: '走吧。', speaker: '林岚' }],
      ['林岚说：“走吧。”'],
    );
    expect(merged).toEqual([
      { core: '前情提要。', speaker: '林岚' },
      { core: '走吧。', speaker: '林岚' },
    ]);
  });
});

describe('roleAiCore model calls', () => {
  it('reuses the configured provider to extract characters', async () => {
    generateTextMock.mockResolvedValueOnce({
      text: '[{"name":"林岚","aliases":[],"gender":"male"}]',
    });
    const cast = await aiCreateCast(aiSettings, ['林岚说道：“走吧。”']);
    expect(cast).toHaveLength(1);
    expect(cast[0]!.name).toBe('林岚');
    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(generateTextMock.mock.calls[0]![0].prompt).toContain('林岚说道');
  });

  it('batches quoted blocks and returns one speaker answer per block', async () => {
    generateTextMock.mockResolvedValueOnce({ text: '["林岚", null]' });
    const answers = await aiDetectSpeakers(
      aiSettings,
      ['林岚说道：“走吧。”', '“我来了。”苏棠答道。'],
      ['林岚', '苏棠'],
      8,
    );
    expect(answers).toEqual([
      { core: '走吧。', speaker: '林岚' },
      { core: '我来了。', speaker: null },
    ]);
    expect(generateTextMock.mock.calls[0]![0].prompt).toContain('Cast: 林岚, 苏棠');
  });
});
