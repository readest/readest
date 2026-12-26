import { TTSUtils } from './TTSUtils';
import type { TTSCharacter, TTSVoice, TTSVoicesGroup } from './types';

/** The characters with the genders learned, by id, of those without one; the same list when none is. */
export const withGenders = (
  characters: TTSCharacter[],
  genders: ReadonlyMap<string, 'female' | 'male'>,
): TTSCharacter[] => {
  if (!characters.some(({ id, gender }) => !gender && genders.has(id))) return characters;
  return characters.map((character) => {
    const gender = character.gender ?? genders.get(character.id);
    return gender ? { ...character, gender } : character;
  });
};

/**
 * Gives each character `isMeant` without a voice for `lang` among these one
 * nobody else has: of their gender where both are known, never of the other,
 * favorites first. Also in place of one given to them before their gender was
 * known, if it is of the other. When there aren't enough, those with the
 * highest number in `heard` get theirs. The same list when nobody gets one.
 */
export const assignVoices = (
  characters: TTSCharacter[],
  lang: string,
  groups: TTSVoicesGroup[],
  readingVoices: readonly (string | undefined)[],
  isMeant: (character: TTSCharacter) => boolean = () => true,
  heard: ReadonlyMap<string, number> = new Map(),
): TTSCharacter[] => {
  const favorites = TTSUtils.getFavoriteVoices();
  const offered = groups
    .flatMap(({ id, disabled, engine = id, voices }) =>
      disabled
        ? []
        : voices.map((voice) => ({
            ...voice,
            favorite: favorites.includes(TTSUtils.favoriteVoiceKey(engine, voice.id)),
          })),
    )
    .filter(({ disabled }) => !disabled);
  const ordered = [
    ...offered.filter(({ favorite }) => favorite),
    ...offered.filter(({ favorite }) => !favorite),
  ];
  const given = new Map<TTSCharacter, string>();
  const listed = new Map(groups.flatMap(({ voices }) => voices.map((voice) => [voice.id, voice])));
  const open = characters.filter((character) => {
    const voice = listed.get(character.voices[lang] ?? '');
    if (!voice) return isMeant(character);
    const { assigned, gender } = character;
    return assigned?.[lang] === voice.id && !!gender && !!voice.gender && voice.gender !== gender;
  });
  open.sort((a, b) => (heard.get(b.id) ?? 0) - (heard.get(a.id) ?? 0));
  const give = (character: TTSCharacter, suits: (gender: TTSVoice['gender']) => boolean) => {
    if (given.has(character)) return;
    const taken = new Set(characters.map((each) => given.get(each) ?? each.voices[lang]));
    const voice = ordered.find(
      ({ id, gender }) => suits(gender) && !taken.has(id) && !readingVoices.includes(id),
    );
    if (voice) given.set(character, voice.id);
  };
  const known = open.filter(({ gender }) => gender);
  // Twice: a voice replaced in the first round suits someone who came before.
  for (const each of [...known, ...known]) give(each, (gender) => gender === each.gender);
  // A woman and a man left with a voice of the other's gender swap them.
  const stuck = known.filter(
    (each) =>
      !given.has(each) &&
      ordered.some(({ id }) => id === each.voices[lang] && !readingVoices.includes(id)),
  );
  const men = stuck.filter(({ gender }) => gender === 'male');
  stuck
    .filter(({ gender }) => gender === 'female')
    .slice(0, men.length)
    .forEach((woman, i) => {
      given.set(woman, men[i]!.voices[lang]!);
      given.set(men[i]!, woman.voices[lang]!);
    });
  for (const each of known) give(each, (gender) => !gender);
  // Who can take any voice waits for those who can't.
  for (const each of open) give(each, () => !each.gender);
  if (!given.size) return characters;
  return characters.map((character) => {
    const voice = given.get(character);
    if (!voice) return character;
    return {
      ...character,
      voices: { ...character.voices, [lang]: voice },
      assigned: { ...character.assigned, [lang]: voice },
    };
  });
};
