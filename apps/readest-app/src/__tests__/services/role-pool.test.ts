import { describe, expect, it } from 'vitest';
import {
  assignRoleVoices,
  createRoleCharacter,
  createRoleTable,
  normalizeRolePool,
  poolFallbackVoice,
  voiceForLang,
} from '@/services/tts/roleStore';

const pool = normalizeRolePool([
  {
    engineId: 'edge',
    voiceUri: 'zh-CN-Narrator',
    name: '旁白',
    gender: '',
    lang: 'zh',
    category: 'narrator',
  },
  {
    engineId: 'edge',
    voiceUri: 'zh-CN-FemaleA',
    name: '温柔女声',
    gender: '',
    lang: 'zh',
    category: 'female',
  },
  {
    engineId: 'edge',
    voiceUri: 'zh-CN-FemaleB',
    name: '清脆女声',
    gender: '',
    lang: 'zh',
    category: 'female',
  },
  {
    engineId: 'edge',
    voiceUri: 'zh-CN-MaleA',
    name: '低沉男声',
    gender: '',
    lang: 'zh',
    category: 'male',
  },
  {
    engineId: 'edge',
    voiceUri: 'en-US-Other',
    name: 'English',
    gender: '',
    lang: 'en',
    category: 'dialogue',
  },
]);

describe('role pool normalization and fallbacks', () => {
  it('infers gender from the voice name and defaults an unknown category', () => {
    const normalized = normalizeRolePool([
      { engineId: 'edge', voiceUri: 'zh-CN-Xiaoxiao', name: '晓晓女声' },
      { engineId: 'edge', voiceUri: 'zh-CN-Yunxi', name: '云希男声' },
    ]);
    expect(normalized[0]).toMatchObject({ gender: 'female', lang: 'zh', category: 'dialogue' });
    expect(normalized[1]).toMatchObject({ gender: 'male', lang: 'zh', category: 'dialogue' });
  });

  it('falls back by category and language', () => {
    expect(poolFallbackVoice(pool, 'narration', 'zh-CN')).toMatchObject({
      voiceUri: 'zh-CN-Narrator',
    });
    expect(poolFallbackVoice(pool, 'female', 'zh')).toMatchObject({
      voiceUri: 'zh-CN-FemaleA',
    });
    expect(poolFallbackVoice(pool, 'narration', 'ja')).toBeNull();
  });
});

describe('one-click voice assignment', () => {
  it('matches gender without repeating a voice and keeps hand-picked voices', () => {
    const table = createRoleTable('Cast', 'book-1');
    const handPicked = { engineId: 'edge', voiceUri: 'my-own-voice' };
    table.characters = [
      createRoleCharacter('甲', { gender: 'female', voiceByLang: { zh: handPicked } }),
      createRoleCharacter('乙', { gender: 'female' }),
      createRoleCharacter('丙', { gender: 'male' }),
      createRoleCharacter('丁', { gender: 'female' }),
    ];
    const { table: assigned, assigned: count } = assignRoleVoices(table, pool, 'zh');
    expect(count).toBe(3);
    expect(voiceForLang(assigned.characters[0], 'zh')).toEqual(handPicked);
    expect(voiceForLang(assigned.characters[1], 'zh')?.voiceUri).toBe('zh-CN-FemaleA');
    expect(voiceForLang(assigned.characters[2], 'zh')?.voiceUri).toBe('zh-CN-MaleA');
    expect(voiceForLang(assigned.characters[3], 'zh')?.voiceUri).toBe('zh-CN-FemaleB');
  });

  it('assigns nothing when the book has no language to bind voices to', () => {
    const table = createRoleTable('Cast', 'book-1');
    table.characters = [createRoleCharacter('甲', { gender: 'female' })];
    const { table: assigned, assigned: count } = assignRoleVoices(table, pool, '');
    expect(count).toBe(0);
    expect(voiceForLang(assigned.characters[0], 'zh')).toBeNull();
  });
});
