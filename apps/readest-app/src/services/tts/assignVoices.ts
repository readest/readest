import { TTSUtils } from './TTSUtils';
import type { TTSCharacter, TTSVoicesGroup } from './types';

/**
 * Gives each character `isMeant` without a voice for `lang` among these one
 * nobody else has: of their gender where both are known, never of the other,
 * favorites first. The same list when there is nobody, or no voice, left.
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
  const listed = new Set(groups.flatMap(({ voices }) => voices.map(({ id }) => id)));
  const open = characters.filter(
    (character) => !listed.has(character.voices[lang] ?? '') && isMeant(character),
  );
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
    return voice ? { ...character, voices: { ...character.voices, [lang]: voice } } : character;
  });
};
