import { TTSUtils } from './TTSUtils';
import type { TTSCharacter, TTSVoicesGroup } from './types';

/**
 * Gives each character `isMeant` without a voice for `lang` among these one
 * nobody else has: of their gender where both are known, never of the other,
 * favorites first. Also in place of one given to them before their gender was
 * known, if it is of the other. The same list when nobody gets one.
 */
export const assignVoices = (
  characters: TTSCharacter[],
  lang: string,
  groups: TTSVoicesGroup[],
  readingVoices: readonly (string | undefined)[],
  isMeant: (character: TTSCharacter) => boolean = () => true,
): TTSCharacter[] => {
  const taken = new Set([...readingVoices, ...characters.map(({ voices }) => voices[lang])]);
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
    .filter(({ id, disabled }) => !disabled && !taken.has(id));
  let free = [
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
  // Who can take any voice waits for those who can't.
  for (const character of [...open.filter((c) => c.gender), ...open.filter((c) => !c.gender)]) {
    const voice = character.gender
      ? (free.find(({ gender }) => gender === character.gender) ??
        free.find(({ gender }) => !gender))
      : free[0];
    if (!voice) continue;
    given.set(character, voice.id);
    free = free.filter(({ id }) => id !== voice.id);
  }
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
