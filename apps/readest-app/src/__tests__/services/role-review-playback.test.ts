import { describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/simplecc', () => ({
  initSimpleCC: () => Promise.resolve(),
  runSimpleCC: () => '',
}));

import { resolveRoleVoices } from '@/services/tts/roleMarks';
import { createRoleCharacter, createRoleTable, voiceForLang } from '@/services/tts/roleStore';
import { useTTSRoleStore, buildRoleVoiceSource } from '@/store/ttsRoleStore';

const linVoice = { engineId: 'edge', voiceUri: 'voice-lin' };
const tangVoice = { engineId: 'edge', voiceUri: 'voice-tang' };

const table = () => {
  const t = createRoleTable('Cast', 'book-1');
  t.characters = [
    createRoleCharacter('林岚', { voiceByLang: { zh: linVoice } }),
    createRoleCharacter('苏棠', { voiceByLang: { zh: tangVoice } }),
  ];
  return t;
};

const voiceFor = (t: ReturnType<typeof table>, roleId: string, lang: string) =>
  voiceForLang(
    t.characters.find((c) => c.id === roleId),
    lang,
  );

describe('manual dialogue review in playback', () => {
  it('lets a manual correction override an AI answer', () => {
    const t = table();
    const sentences = [{ name: '0', text: '“走吧。”' }];
    const speakerMap = {
      savedAt: 1,
      blocks: [{ core: '走吧。', speaker: '林岚' }],
      manual: { '走吧。': '苏棠' },
    };
    const voices = resolveRoleVoices(
      sentences,
      [t],
      (id, lang) => voiceFor(t, id, lang),
      speakerMap,
      'zh',
    );
    expect(voices.get('0')).toBe('voice-tang');
  });

  it('marks a line as narration with a null manual value', () => {
    const t = table();
    const sentences = [{ name: '0', text: '林岚说道：“走吧。”' }];
    const speakerMap = {
      savedAt: 1,
      blocks: [{ core: '走吧。', speaker: '林岚' }],
      manual: { '走吧。': null },
    };
    const voices = resolveRoleVoices(
      sentences,
      [t],
      (id, lang) => voiceFor(t, id, lang),
      speakerMap,
      'zh',
    );
    expect(voices.has('0')).toBe(false);
  });

  it('routes a manual narration override to the narrator bucket', () => {
    const t = table();
    const sentences = [{ name: '0', text: '林岚说道：“走吧。”' }];
    const speakerMap = {
      savedAt: 1,
      blocks: [{ core: '走吧。', speaker: '林岚' }],
      manual: { '走吧。': null },
    };
    const voices = resolveRoleVoices(
      sentences,
      [t],
      (id, lang) => voiceFor(t, id, lang),
      speakerMap,
      'zh',
      (kind) => ({ engineId: 'edge', voiceUri: `voice-${kind}` }),
    );
    expect(voices.get('0')).toBe('voice-narration');
  });

  it('stores a manual narrator choice as a null override', () => {
    const t = createRoleTable('Cast', 'book-1');
    useTTSRoleStore.setState({ globalConfig: { tables: [t], pool: [] } });
    useTTSRoleStore.getState().setManualSpeaker(null, t.id, '走吧。', null);
    expect(useTTSRoleStore.getState().globalConfig.tables?.[0]?.speakerMap?.manual).toEqual({
      '走吧。': null,
    });
    useTTSRoleStore.getState().setManualSpeaker(null, t.id, '走吧。', '林岚');
    expect(useTTSRoleStore.getState().globalConfig.tables?.[0]?.speakerMap?.manual).toEqual({
      '走吧。': '林岚',
    });
  });

  it('forwards manual corrections into the playback voice source without AI blocks', () => {
    const t = table();
    t.speakerMap = { savedAt: 1, blocks: [], manual: { '走吧。': '苏棠', '小心。': null } };
    useTTSRoleStore.setState({
      globalConfig: { tables: [t], pool: [] },
      bookConfig: { enabled: true, bookKey: 'book-1' },
    });
    const source = buildRoleVoiceSource('book-1');
    expect(source?.speakerMap?.manual).toEqual({ '走吧。': '苏棠', '小心。': null });
    const voices = resolveRoleVoices(
      [{ name: '0', text: '“走吧。”' }],
      source!.tables,
      source!.voiceFor,
      source!.speakerMap,
      'zh',
    );
    expect(voices.get('0')).toBe('voice-tang');
  });
});
