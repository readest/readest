import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/simplecc', () => ({
  initSimpleCC: () => Promise.resolve(),
  runSimpleCC: () => '',
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: {
    getState: () => ({ getConfig: () => null }),
  },
}));
import { injectMarkVoices, resolveRoleVoices } from '@/services/tts/roleMarks';
import {
  createRoleCharacter,
  createRoleTable,
  normalizeRolePool,
  poolFallbackVoice,
} from '@/services/tts/roleStore';
import { buildRoleVoiceSource, roleVoiceSignature, useTTSRoleStore } from '@/store/ttsRoleStore';

const BOOK_KEY = '0123456789abcdef0123456789abcdef-open-1';

const pool = normalizeRolePool([
  { engineId: 'edge', voiceUri: 'narrator-voice', name: '旁白', category: 'narrator', lang: 'zh' },
  {
    engineId: 'edge',
    voiceUri: 'dialogue-voice',
    name: '通用对白',
    category: 'dialogue',
    lang: 'zh',
  },
  { engineId: 'edge', voiceUri: 'female-voice', name: '女声', category: 'female', lang: 'zh' },
]);
const fallbackFor = (kind: 'narration' | 'dialogue' | '' | 'female' | 'male', lang: string) =>
  poolFallbackVoice(pool, kind, lang);

afterEach(() => {
  useTTSRoleStore.setState({ globalConfig: { tables: [] }, bookConfig: {} });
});

describe('pool fallbacks in playback', () => {
  it('uses the narration voice for narration and generic dialogue for unassigned speech', () => {
    const table = createRoleTable('Cast', 'book-1');
    const sentences = [
      { name: '0', text: '门开了。' },
      { name: '1', text: '“走吧。”' },
    ];
    const voices = resolveRoleVoices(sentences, [table], () => null, undefined, 'zh', fallbackFor);
    expect(voices.get('0')).toBe('narrator-voice');
    expect(voices.get('1')).toBe('dialogue-voice');
    expect(injectMarkVoices('<mark name="0">门开了。</mark>', voices)).toContain(
      'voice="narrator-voice"',
    );
  });

  it('works without any character table once the book enables multi-role narration', () => {
    useTTSRoleStore.setState({
      globalConfig: { tables: [], pool },
      bookConfig: { enabled: true, bookKey: BOOK_KEY },
    });
    const source = buildRoleVoiceSource(BOOK_KEY);
    expect(source).not.toBeNull();
    expect(source?.tables).toEqual([]);
    const sentences = [
      { name: '0', text: '门开了。' },
      { name: '1', text: '“走吧。”' },
    ];
    const voices = resolveRoleVoices(
      sentences,
      source!.tables,
      source!.voiceFor,
      source!.speakerMap,
      'zh',
      source!.fallbackFor,
    );
    expect(voices.get('0')).toBe('narrator-voice');
    expect(voices.get('1')).toBe('dialogue-voice');
  });

  it('sends an AI narration answer to the narrator bucket, not the dialogue buckets', () => {
    const table = createRoleTable('Cast', BOOK_KEY);
    table.characters = [createRoleCharacter('林岚', { gender: 'female' })];
    table.speakerMap = { savedAt: 1, blocks: [{ core: '走吧。', speaker: null }] };
    const sentences = [
      { name: '0', text: '林岚说道：' },
      { name: '1', text: '“走吧。”' },
    ];
    const voices = resolveRoleVoices(
      sentences,
      [table],
      () => null,
      table.speakerMap,
      'zh',
      fallbackFor,
    );
    expect(voices.get('0')).toBe('narrator-voice');
    expect(voices.get('1')).toBe('narrator-voice');
  });

  it('invalidates the playback signature when a pool entry changes bucket', () => {
    useTTSRoleStore.setState({
      globalConfig: { tables: [], pool: normalizeRolePool([pool[0]!]) },
    });
    const before = roleVoiceSignature(BOOK_KEY);
    useTTSRoleStore.setState({
      globalConfig: {
        tables: [],
        pool: normalizeRolePool([{ ...pool[0]!, category: 'dialogue' }]),
      },
    });
    const after = roleVoiceSignature(BOOK_KEY);
    expect(after).not.toBe(before);
  });
});
