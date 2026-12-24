import { describe, expect, it } from 'vitest';
import { injectMarkVoices, resolveRoleVoices } from '@/services/tts/roleMarks';
import { createRoleCharacter, createRoleTable, voiceForLang } from '@/services/tts/roleStore';
import type { TTSRoleTable, TTSRoleVoice } from '@/types/book';

const BOOK_KEY = '0123456789abcdef0123456789abcdef-open-1';
const linVoice = { engineId: 'edge', voiceUri: 'voice-lin' };
const suVoice = { engineId: 'edge', voiceUri: 'voice-su' };

const table = () => {
  const t = createRoleTable('Cast', BOOK_KEY);
  t.characters = [
    createRoleCharacter('林岚', { aliases: ['岚哥'], voiceByLang: { zh: linVoice } }),
    createRoleCharacter('苏棠', { voiceByLang: { zh: suVoice } }),
  ];
  return t;
};

const sourceOf = (t: TTSRoleTable, blocks: { core: string; speaker: string | null }[]) => ({
  tables: [t],
  voiceFor: (roleId: string, lang: string): TTSRoleVoice | null =>
    voiceForLang(
      t.characters.find((c) => c.id === roleId),
      lang,
    ),
  speakerMap: { savedAt: 1, blocks },
});

describe('AI speaker answers in playback', () => {
  it('overrides a rule-layer guess with the stored AI answer', () => {
    const t = table();
    const sentences = [
      { name: '0', text: '门开了。' },
      { name: '1', text: '“走吧。”' },
    ];
    const source = sourceOf(t, [{ core: '走吧。', speaker: '苏棠' }]);
    const voices = resolveRoleVoices(
      sentences,
      source.tables,
      source.voiceFor,
      source.speakerMap,
      'zh',
    );
    expect(voices.get('1')).toBe('voice-su');
    expect(injectMarkVoices('<mark name="1">“走吧。”</mark>', voices)).toContain(
      'name="1" voice="voice-su"',
    );
  });

  it('resolves an AI answer written as an alias', () => {
    const t = table();
    const sentences = [
      { name: '0', text: '门开了。' },
      { name: '1', text: '“走吧。”' },
    ];
    const source = sourceOf(t, [{ core: '走吧。', speaker: '岚哥' }]);
    const voices = resolveRoleVoices(
      sentences,
      source.tables,
      source.voiceFor,
      source.speakerMap,
      'zh',
    );
    expect(voices.get('1')).toBe('voice-lin');
  });

  it('clears a voice when the AI answer says narration', () => {
    const t = table();
    const sentences = [
      { name: '0', text: '林岚说道：' },
      { name: '1', text: '“走吧。”' },
    ];
    const source = sourceOf(t, [{ core: '走吧。', speaker: null }]);
    const voices = resolveRoleVoices(
      sentences,
      source.tables,
      source.voiceFor,
      source.speakerMap,
      'zh',
    );
    expect(voices.has('1')).toBe(false);
  });

  it('drops an AI answer naming the listener the narration named', () => {
    const t = table();
    const sentences = [
      { name: '0', text: '“哼。”' },
      { name: '1', text: '林岚认为这很可笑。' },
    ];
    const source = sourceOf(t, [{ core: '哼。', speaker: '林岚' }]);
    const voices = resolveRoleVoices(
      sentences,
      source.tables,
      source.voiceFor,
      source.speakerMap,
      'zh',
    );
    expect(voices.has('0')).toBe(false);
  });
});
