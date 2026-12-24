import { describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/simplecc', () => ({
  initSimpleCC: () => Promise.resolve(),
  runSimpleCC: () => '',
}));

import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';
import { injectMarkVoices, resolveRoleVoices } from '@/services/tts/roleMarks';
import { createRoleCharacter, createRoleTable, voiceForLang } from '@/services/tts/roleStore';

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
    t.characters.find((character) => character.id === roleId),
    lang,
  );

const fallbackFor = (kind: string) => ({ engineId: 'edge', voiceUri: `voice-${kind}` });

const splitSentences = (ssml: string) =>
  parseSSMLMarks(splitQuotedAttributionMarks(ssml)).marks.map((mark) => ({
    name: mark.name,
    text: mark.text,
  }));

describe('quoted-attribution split in playback', () => {
  it('resolves a separate voice for each split run and keeps the parent as origin', () => {
    const t = table();
    const ssml = '<speak><mark name="0"/>门开了。<mark name="1"/>林岚说道：“走吧。”</speak>';
    const sentences = splitSentences(ssml);
    expect(sentences.map((sentence) => sentence.name)).toEqual(['0', '1', '1~1']);

    const voices = resolveRoleVoices(
      sentences,
      [t],
      (id, lang) => voiceFor(t, id, lang),
      undefined,
      'zh',
      fallbackFor,
    );
    expect(voices.get('0')).toBe('voice-narration');
    expect(voices.get('1')).toBe('voice-narration');
    expect(voices.get('1~1')).toBe('voice-lin');

    const spoken = injectMarkVoices(splitQuotedAttributionMarks(ssml), voices);
    const marks = parseSSMLMarks(spoken).marks;
    expect(marks.find((mark) => mark.name === '1')).toMatchObject({
      originName: '1',
      voice: 'voice-narration',
      text: '林岚说道：',
    });
    expect(marks.find((mark) => mark.name === '1~1')).toMatchObject({
      originName: '1',
      voice: 'voice-lin',
      text: '“走吧。”',
    });
  });

  it('applies a manual correction to the quoted run it covers', () => {
    const t = table();
    const sentences = splitSentences('<speak><mark name="1"/>林岚说道：“走吧。”</speak>');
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
      fallbackFor,
    );
    expect(voices.get('1')).toBe('voice-narration');
    expect(voices.get('1~1')).toBe('voice-tang');
  });

  it('matches a stored answer after the spoken copy rewrites punctuation', () => {
    const t = table();
    const sentences = splitSentences('<speak><mark name="1"/>林岚说道：“等等,,别走。”</speak>');
    const speakerMap = {
      savedAt: 1,
      blocks: [{ core: '等等——别走。', speaker: '林岚' }],
    };
    const voices = resolveRoleVoices(
      sentences,
      [t],
      (id, lang) => voiceFor(t, id, lang),
      speakerMap,
      'zh',
      fallbackFor,
    );
    expect(voices.get('1')).toBe('voice-narration');
    expect(voices.get('1~1')).toBe('voice-lin');
  });

  it('propagates an answered speaker to the other runs of the same quote block', () => {
    const t = table();
    const sentences = splitSentences(
      '<speak><mark name="1"/>“先走。<mark name="2"/>别等我。”</speak>',
    );
    const speakerMap = {
      savedAt: 1,
      blocks: [{ core: '先走。', speaker: '苏棠' }],
    };
    const voices = resolveRoleVoices(
      sentences,
      [t],
      (id, lang) => voiceFor(t, id, lang),
      speakerMap,
      'zh',
      fallbackFor,
    );
    expect(voices.get('1')).toBe('voice-tang');
    expect(voices.get('2')).toBe('voice-tang');
  });

  it('gives a wedged narration tag the narration voice between two quoted runs', () => {
    const t = table();
    const sentences = splitSentences('<speak><mark name="2"/>“走吧，”林岚说，“等等。”</speak>');
    const voices = resolveRoleVoices(
      sentences,
      [t],
      (id, lang) => voiceFor(t, id, lang),
      undefined,
      'zh',
      fallbackFor,
    );
    expect(sentences.map((sentence) => sentence.name)).toEqual(['2', '2~1', '2~2']);
    expect(voices.get('2')).toBe('voice-lin');
    expect(voices.get('2~1')).toBe('voice-narration');
    expect(voices.get('2~2')).toBe('voice-lin');
  });
});
