import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/simplecc', () => ({
  initSimpleCC: () => Promise.resolve(),
  runSimpleCC: () => '',
}));

const persistedSwitch = vi.hoisted(() => ({ enabledFor: new Set<string>() }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: {
    getState: () => ({
      getConfig: (key: string | null) =>
        key && persistedSwitch.enabledFor.has(key)
          ? { viewSettings: { ttsRoleVoices: { enabled: true } } }
          : null,
    }),
  },
}));
import { injectMarkVoices } from '@/services/tts/roleMarks';
import { createRoleDetectCarry, detectRolesInParagraph } from '@/services/tts/roleDetect';
import { createRoleCharacter, createRoleTable, voiceForLang } from '@/services/tts/roleStore';
import { useTTSRoleStore, buildRoleVoiceSource, getBookRoleEnabled } from '@/store/ttsRoleStore';
import { _resetRoleDataFileForTest } from '@/services/tts/roleDataFile';

const BOOK_KEY = '0123456789abcdef0123456789abcdef-open-1';
const voices = {
  harry: { engineId: 'edge', voiceUri: 'en-US-Harry' },
  hermione: { engineId: 'edge', voiceUri: 'en-US-Hermione' },
};

const resolveMarks = (ssml: string, bookKey: string) => {
  const source = buildRoleVoiceSource(bookKey);
  if (!source) return ssml;
  const markRe = /<mark\b[^>]*name="([^"]*)"[^>]*>([^<]*)/g;
  const sentences: { name: string; text: string }[] = [];
  for (const match of ssml.matchAll(markRe)) {
    sentences.push({ name: match[1]!, text: match[2]! });
  }
  const detected = detectRolesInParagraph(sentences, source.tables, createRoleDetectCarry());
  const byMark = new Map<string, string>();
  for (let i = 0; i < detected.length; i += 1) {
    const item = detected[i]!;
    if (!item.dialogue || !item.roleId) continue;
    const voice = source.voiceFor(item.roleId, 'zh');
    if (voice?.voiceUri) byMark.set(item.name, voice.voiceUri);
  }
  return injectMarkVoices(ssml, byMark);
};

describe('PR1 multi-role playback chain', () => {
  beforeEach(() => {
    _resetRoleDataFileForTest();
    persistedSwitch.enabledFor.clear();
    useTTSRoleStore.setState({ globalConfig: { tables: [] }, bookConfig: {} });
  });

  it('keeps a book off until the reader opts in', () => {
    const table = createRoleTable('Cast', BOOK_KEY);
    table.characters = [createRoleCharacter('Harry', { voiceByLang: { en: voices.harry } })];
    useTTSRoleStore.setState({ globalConfig: { tables: [table] }, bookConfig: {} });

    expect(buildRoleVoiceSource(BOOK_KEY)).toBeNull();
    useTTSRoleStore.setState({ bookConfig: { enabled: true, bookKey: BOOK_KEY } });
    expect(buildRoleVoiceSource(BOOK_KEY)?.tables).toHaveLength(1);
    expect(buildRoleVoiceSource('fedcba9876543210fedcba9876543210-open-2')).toBeNull();
  });

  it('does not carry the live switch to another book', () => {
    const other = 'fedcba9876543210fedcba9876543210-open-2';
    const table = createRoleTable('Cast', BOOK_KEY);
    useTTSRoleStore.setState({
      globalConfig: { tables: [table] },
      bookConfig: { enabled: true, bookKey: BOOK_KEY },
    });
    expect(getBookRoleEnabled(BOOK_KEY)).toBe(true);
    expect(getBookRoleEnabled(other)).toBe(false);
  });

  it('falls back to the persisted book setting before the switch was toggled in this session', () => {
    const table = createRoleTable('Cast', BOOK_KEY);
    useTTSRoleStore.setState({ globalConfig: { tables: [table] }, bookConfig: {} });
    expect(getBookRoleEnabled(BOOK_KEY)).toBe(false);
    persistedSwitch.enabledFor.add(BOOK_KEY);
    expect(getBookRoleEnabled(BOOK_KEY)).toBe(true);
    expect(buildRoleVoiceSource(BOOK_KEY)?.tables).toHaveLength(1);
  });

  it('attaches the character voice only to that character dialogue', () => {
    const table = createRoleTable('Cast', BOOK_KEY);
    const harry = createRoleCharacter('洛伊', {
      voiceByLang: { zh: voices.harry },
      aliases: ['洛伊波特'],
    });
    const hermione = createRoleCharacter('莉娜', {
      voiceByLang: { zh: voices.hermione },
    });
    table.characters = [harry, hermione];
    useTTSRoleStore.setState({
      globalConfig: { tables: [table] },
      bookConfig: { enabled: true, bookKey: BOOK_KEY },
    });

    const ssml =
      '<mark name="0">门开了，风很冷。</mark>' +
      '<mark name="1">洛伊说道：“进来吧。”</mark>' +
      '<mark name="2">莉娜答道：“我在这儿。”</mark>';
    const spoken = resolveMarks(ssml, BOOK_KEY);
    expect(spoken).toContain(`name="1" voice="en-US-Harry"`);
    expect(spoken).toContain(`name="2" voice="en-US-Hermione"`);
    expect(spoken).toContain('<mark name="0">门开了，风很冷。</mark>');
  });

  it('resolves language-specific voices and leaves unknown languages empty', () => {
    const character = createRoleCharacter('Harry', {
      voiceByLang: { en: voices.harry, 'zh-CN': { engineId: 'edge', voiceUri: 'zh-CN-Yunxi' } },
    });
    expect(voiceForLang(character, 'en-US')).toEqual(voices.harry);
    expect(voiceForLang(character, 'zh')).toEqual({
      engineId: 'edge',
      voiceUri: 'zh-CN-Yunxi',
    });
    expect(voiceForLang(character, 'ja')).toBeNull();
  });

  it('replaces an existing voice attribute rather than duplicating it', () => {
    expect(injectMarkVoices('<mark name="0" voice="old">Hi</mark>', new Map([['0', 'new']]))).toBe(
      '<mark name="0" voice="new">Hi</mark>',
    );
  });
});
