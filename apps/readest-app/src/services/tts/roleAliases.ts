// Alias hygiene shared by the character editor, normalisation and playback
// detection. Relation phrases such as "X's wife Y" must never become X's
// alias: the longest-name match would then read Y's lines in X's voice.

const STRUCTURE_BAD =
  /的|夫妇|夫妻|二人|两人|俩人|两口子|一家|家人|全家|父子|兄弟|等人|众人|几个|一名|一个|各位|大家|家里|家中/;
const GENERIC_BAD = /说话人|小人|老爷|军官|奸贼|大坏人|头儿|带兵的|此人|其人|家伙|他们|她们/;
const DEMONSTRATIVE_BAD = /^[那这]/;

const GENERIC_ADDRESS = new Set([
  '说话人',
  '说话的人',
  '旁白',
  '叙述者',
  '那人',
  '这人',
  '此人',
  '其人',
  '那位',
  '这位',
  '对方',
  '来人',
  '有人',
  '某人',
  '旁人',
  '众人',
  '众位',
  '大家',
  '他们',
  '她们',
  '你们',
  '二人',
  '两人',
  '俩人',
  '那二人',
  '这二人',
  '那两人',
  '这两人',
]);
const GENERIC_ADDRESS_RE =
  /^(那|这|此|其)(人|位|个|厮|汉子|妇人|女子|男子|少年|老头|老者|孩子|家伙|小子|姑娘|和尚|道士|官人|客人|后生)$/;

const FEMALE_TERMS =
  /妻子|浑家|夫人|太太|姑娘|小姐|女人|妇女|婆婆|母亲|妈妈|姐姐|妹妹|嫂子|娘子|女儿|丫头|姨母|婶婶/;
const MALE_TERMS = /丈夫|先生|公子|男人|父亲|爸爸|爹|哥哥|弟弟|儿子|小子|郎君/;

const MAX_ALIASES = 10;

export interface AliasOwner {
  name?: string;
  gender?: string;
  aliases?: string[];
}

const norm = (value: unknown): string =>
  String(value ?? '')
    .replace(/\s+/g, '')
    .trim();

export const isGenericAddress = (value: unknown): boolean => {
  const name = norm(value);
  if (!name) return false;
  return GENERIC_ADDRESS.has(name) || GENERIC_ADDRESS_RE.test(name);
};

export const isRelationalPhrase = (primary: string, alias: string): boolean => {
  const base = norm(primary);
  const other = norm(alias);
  if (!base || !other || base === other) return false;
  if (!other.startsWith(base)) return false;
  const rest = other.slice(base.length);
  return Boolean(rest) && (/^[的之]/.test(rest) || STRUCTURE_BAD.test(rest.slice(0, 2)));
};

export const isBadAlias = (
  alias: string,
  character: AliasOwner | null | undefined,
  allCharacters: readonly AliasOwner[] = [],
): boolean => {
  const name = norm(alias);
  if (!name || name.length < 2 || name.length > 24) return true;
  const primary = norm(character?.name);
  if (primary && name === primary) return true;
  if (STRUCTURE_BAD.test(name) || GENERIC_BAD.test(name) || DEMONSTRATIVE_BAD.test(name))
    return true;
  if (isRelationalPhrase(primary, name)) return true;
  const gender = String(character?.gender || '');
  if (gender === 'male' && FEMALE_TERMS.test(name)) return true;
  if (gender === 'female' && MALE_TERMS.test(name)) return true;
  for (const other of allCharacters) {
    if (other === character) continue;
    const otherName = norm(other?.name);
    if (otherName.length >= 2 && name.includes(otherName)) return true;
  }
  return false;
};

export const sanitizeAliases = (
  aliases: unknown,
  character: AliasOwner | null | undefined,
  allCharacters: readonly AliasOwner[] = [],
): string[] => {
  if (!Array.isArray(aliases)) return [];
  const kept: string[] = [];
  for (const alias of aliases) {
    const name = String(alias ?? '').trim();
    if (!name || kept.includes(name) || isBadAlias(name, character, allCharacters)) continue;
    kept.push(name);
    if (kept.length >= MAX_ALIASES) break;
  }
  return kept;
};
