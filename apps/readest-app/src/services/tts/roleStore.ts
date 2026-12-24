import type {
  TTSRoleCharacter,
  TTSRoleGender,
  TTSRolePoolCategory,
  TTSRolePoolItem,
  TTSRoleSpeakerMap,
  TTSRoleTable,
  TTSRoleVoice,
  TTSRoleVoicesConfig,
} from '@/types/book';
import { isLyricColorKey } from '@/utils/lyricColors';
import { sanitizeAliases } from './roleAliases';

// A voice is always the (engine, voice) pair: a bare voice id goes mute as
// soon as another engine speaks, so the owning engine travels with it.
// A reader `bookKey` is `${contentHash}-${uniqueId()}`; the uniqueId suffix is
// minted afresh on every open, so only the 32-hex content hash is stable.
export const bookHashOf = (bookKey: string | null | undefined): string => {
  const key = String(bookKey || '');
  return /^[0-9a-f]{32}-/i.test(key) ? key.split('-')[0]! : key;
};

export interface RoleVoiceSource {
  tables: TTSRoleTable[];
  voiceFor: (roleId: string, lang: string) => TTSRoleVoice | null;
  fallbackFor?: (
    kind: 'narration' | 'dialogue' | TTSRoleGender,
    lang: string,
  ) => TTSRoleVoice | null;
  speakerMap?: TTSRoleSpeakerMap;
  signature: string;
}

export const makeRoleId = (): string =>
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `role-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const normalizeVoice = (voice: Partial<TTSRoleVoice> | null | undefined): TTSRoleVoice => ({
  engineId: String(voice?.engineId || ''),
  voiceUri: String(voice?.voiceUri || ''),
});

const normalizeGender = (value: unknown): TTSRoleGender =>
  value === 'male' || value === 'female' ? value : '';

export const createRoleTable = (title: string, bookKey?: string): TTSRoleTable => ({
  id: makeRoleId(),
  title: String(title || '')
    .trim()
    .slice(0, 60),
  updatedAt: Date.now(),
  characters: [],
  ...(bookKey ? { bookKey: bookHashOf(bookKey), scope: 'book' as const } : {}),
});

export const createRoleCharacter = (
  name: string,
  extra: Partial<TTSRoleCharacter> = {},
): TTSRoleCharacter => ({
  id: makeRoleId(),
  name: String(name || '')
    .trim()
    .slice(0, 24),
  aliases: [],
  gender: '',
  voiceByLang: {},
  ...extra,
});

export const normalizeRoleCharacter = (raw: Partial<TTSRoleCharacter>): TTSRoleCharacter | null => {
  const name = String(raw.name || '')
    .trim()
    .slice(0, 24);
  if (!name) return null;
  const color = typeof raw.color === 'string' && isLyricColorKey(raw.color) ? raw.color : undefined;
  const character: TTSRoleCharacter = {
    id: String(raw.id || makeRoleId()),
    name,
    aliases: [],
    gender: normalizeGender(raw.gender),
    voiceByLang: {},
    ...(color ? { color } : {}),
  };
  character.aliases = sanitizeAliases(raw.aliases, character);
  for (const [lang, voice] of Object.entries(raw.voiceByLang || {})) {
    const normalized = normalizeVoice(voice);
    if (normalized.voiceUri) character.voiceByLang[lang] = normalized;
  }
  return character;
};

const normalizeSpeakerMap = (raw: unknown): TTSRoleSpeakerMap | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Partial<TTSRoleSpeakerMap>;
  if (!Array.isArray(record.blocks)) return undefined;
  const blocks = record.blocks
    .map((block) => ({
      core: String(block?.core ?? '').trim(),
      speaker: block?.speaker ? String(block.speaker).trim() || null : null,
    }))
    .filter((block) => !!block.core);
  const manual: Record<string, string | null> = {};
  if (record.manual && typeof record.manual === 'object') {
    for (const [core, speaker] of Object.entries(record.manual)) {
      const key = core.trim();
      if (key) manual[key] = speaker ? String(speaker).trim() || null : null;
    }
  }
  // A table can hold manual corrections before any AI pass has run.
  if (!blocks.length && !Object.keys(manual).length) return undefined;
  return {
    savedAt: Number(record.savedAt) || Date.now(),
    blocks,
    ...(Object.keys(manual).length ? { manual } : {}),
  };
};

export const normalizeRoleTable = (raw: Partial<TTSRoleTable> | null): TTSRoleTable | null => {
  if (!raw || typeof raw !== 'object') return null;
  const characters = (Array.isArray(raw.characters) ? raw.characters : [])
    .map((character) => normalizeRoleCharacter(character))
    .filter((character): character is TTSRoleCharacter => !!character);
  for (const character of characters) {
    character.aliases = sanitizeAliases(character.aliases, character, characters);
  }
  const speakerMap = normalizeSpeakerMap(raw.speakerMap);
  return {
    id: String(raw.id || makeRoleId()),
    title: String(raw.title || '').slice(0, 60),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    characters,
    ...(speakerMap ? { speakerMap } : {}),
    ...(raw.bookKey !== undefined ? { bookKey: String(raw.bookKey || '') } : {}),
    ...(raw.scope === 'global' || raw.scope === 'book' ? { scope: raw.scope } : {}),
    ...(raw.enabled !== undefined ? { enabled: raw.enabled !== false } : {}),
  };
};

export const ROLE_POOL_CATEGORIES: readonly TTSRolePoolCategory[] = [
  'narrator',
  'dialogue',
  'female',
  'male',
];

// Infer a blank pool entry's gender from its voice name/ID so one-click
// assignment can use it without making the user tag every candidate.
export const voiceGenderOf = (name: string, voiceUri: string): TTSRoleGender => {
  const text = `${name} ${voiceUri}`.toLowerCase();
  if (/female|woman|girl|女|少女|阿姨|太太|小姐|妈妈|奶奶/.test(text)) return 'female';
  if (/male|man|boy|男|少年|大叔|爷爷|先生|爸爸/.test(text)) return 'male';
  return '';
};

const voiceLangOf = (voiceUri: string, lang = ''): string => {
  const explicit = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  if (explicit) return explicit;
  const matched = /^(zh|en|ja|ko|fr|de|es|it|pt|ru|ar|th)[-_]/i.exec(voiceUri);
  return matched ? matched[1]!.toLowerCase() : '';
};

export const normalizeRolePool = (raw: unknown): TTSRolePoolItem[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const record = item as Record<string, unknown>;
      const voiceUri = String(record['voiceUri'] ?? '');
      if (!voiceUri) return null;
      const category = ROLE_POOL_CATEGORIES.includes(record['category'] as TTSRolePoolCategory)
        ? (record['category'] as TTSRolePoolCategory)
        : 'dialogue';
      const name = String(record['name'] ?? voiceUri).slice(0, 80);
      const gender =
        record['gender'] === 'female' || record['gender'] === 'male'
          ? record['gender']
          : voiceGenderOf(name, voiceUri);
      return {
        engineId: String(record['engineId'] ?? ''),
        voiceUri,
        name,
        gender,
        lang: voiceLangOf(voiceUri, String(record['lang'] ?? '')),
        category,
      };
    })
    .filter((item): item is TTSRolePoolItem => !!item);
};

export const normalizeRoleConfig = (
  raw: Partial<TTSRoleVoicesConfig> | undefined | null,
): TTSRoleVoicesConfig => ({
  tables: (Array.isArray(raw?.tables) ? raw.tables : [])
    .map((table) => normalizeRoleTable(table))
    .filter((table): table is TTSRoleTable => !!table),
  pool: normalizeRolePool(raw?.pool),
});

const poolLangMatches = (item: TTSRolePoolItem, lang: string): boolean => {
  const code = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  return !code || !item.lang || item.lang === code;
};

/** Narrator / generic-dialogue / gender fallback for a language. */
export const poolFallbackVoice = (
  pool: readonly TTSRolePoolItem[],
  kind: 'narration' | 'dialogue' | TTSRoleGender,
  lang: string,
): TTSRoleVoice | null => {
  const candidates = pool.filter((item) => poolLangMatches(item, lang));
  const priority: readonly TTSRolePoolCategory[] =
    kind === 'narration'
      ? ['narrator', 'dialogue']
      : kind === 'dialogue'
        ? ['dialogue', 'narrator']
        : [kind === 'female' ? 'female' : 'male', 'dialogue', 'narrator'];
  for (const category of priority) {
    const match = candidates.find((item) => item.category === category);
    if (match) return { engineId: match.engineId, voiceUri: match.voiceUri };
  }
  return null;
};

/**
 * One-off assignment from the pool to characters. Gender-matched candidates
 * win and each voice is handed out at most once; hand-picked voices are kept.
 */
export const assignRoleVoices = (
  table: TTSRoleTable,
  pool: readonly TTSRolePoolItem[],
  lang: string,
): { table: TTSRoleTable; assigned: number } => {
  const code = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  // Without a language there is no voiceByLang bucket to write into.
  if (!code) return { table, assigned: 0 };
  const usable = pool.filter((item) => poolLangMatches(item, lang));
  const used = new Set<string>(
    table.characters
      .map((character) => voiceForLang(character, code)?.voiceUri)
      .filter((uri): uri is string => !!uri),
  );
  let assigned = 0;
  const characters = table.characters.map((character) => {
    if (voiceForLang(character, code)?.voiceUri) return character;
    const gender = character.gender;
    const candidates = usable.filter(
      (item) =>
        item.category !== 'narrator' &&
        item.category !== 'dialogue' &&
        !used.has(item.voiceUri) &&
        (!gender || item.gender === gender || !item.gender),
    );
    const exact = candidates.find((item) => gender && item.gender === gender);
    const picked = exact ?? candidates[0];
    if (!picked) return character;
    used.add(picked.voiceUri);
    assigned += 1;
    return setVoiceForLang(character, code, {
      engineId: picked.engineId,
      voiceUri: picked.voiceUri,
    });
  });
  return { table: { ...table, characters, updatedAt: Date.now() }, assigned };
};

export const listRoleTables = (tables: TTSRoleTable[] | undefined): TTSRoleTable[] =>
  (tables ?? [])
    .filter((table) => table && table.id)
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));

// The tables a book reads with: its own enabled ones first, then global ones.
// The caller's order is the matching priority (own names win).
export const activeRoleTables = (
  tables: TTSRoleTable[] | undefined,
  bookKey: string | null,
): TTSRoleTable[] => {
  const all = listRoleTables(tables).filter((table) => table.enabled !== false);
  const hash = bookHashOf(bookKey);
  const own = all.filter((table) => !!hash && bookHashOf(table.bookKey) === hash);
  const globals = all.filter(
    (table) => table.scope === 'global' && (!hash || bookHashOf(table.bookKey) !== hash),
  );
  return [...own, ...globals];
};

// The voice a character speaks in a given language: the per-language entry
// first, then any entry whose language matches, never another language's.
export const voiceForLang = (
  character: TTSRoleCharacter | null | undefined,
  lang: string,
): TTSRoleVoice | null => {
  if (!character) return null;
  const code = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  if (!code) return null;
  const byLang = character.voiceByLang || {};
  if (byLang[code]?.voiceUri) return byLang[code]!;
  for (const [key, voice] of Object.entries(byLang)) {
    if (key.split('-')[0]!.toLowerCase() === code && voice?.voiceUri) return voice;
  }
  return null;
};

export const setVoiceForLang = (
  character: TTSRoleCharacter,
  lang: string,
  voice: TTSRoleVoice | null,
): TTSRoleCharacter => {
  const code = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  if (!code) return character;
  const voiceByLang = { ...(character.voiceByLang || {}) };
  if (!voice?.voiceUri) delete voiceByLang[code];
  else voiceByLang[code] = normalizeVoice(voice);
  return { ...character, voiceByLang };
};

export const findSpeaker = (
  tables: readonly TTSRoleTable[],
  name: string,
): TTSRoleCharacter | undefined => {
  const target = String(name || '')
    .trim()
    .toLowerCase();
  if (!target) return undefined;
  for (const table of tables) {
    for (const character of table.characters) {
      if (
        character.name.toLowerCase() === target ||
        character.aliases.some((alias) => alias.toLowerCase() === target)
      ) {
        return character;
      }
    }
  }
  return undefined;
};
