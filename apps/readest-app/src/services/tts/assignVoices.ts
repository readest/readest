import type { TTSCharacter, TTSVoicesGroup } from './types';

/**
 * Gives each character without a voice for `lang` one nobody else has: of
 * their gender where both are known, never of the other, `favorites` first.
 * The same list when there is nobody, or no voice, left.
 */
export const assignVoices = (
  characters: TTSCharacter[],
  lang: string,
  groups: TTSVoicesGroup[],
  favorites: readonly string[],
  readingVoices: readonly (string | undefined)[],
): TTSCharacter[] => {
  const taken = new Set([...readingVoices, ...characters.map(({ voices }) => voices[lang])]);
  const offered = groups
    .flatMap((group) => (group.disabled ? [] : group.voices))
    .filter(({ id, disabled }) => !disabled && !taken.has(id));
  const free = [
    ...offered.filter(({ id }) => favorites.includes(id)),
    ...offered.filter(({ id }) => !favorites.includes(id)),
  ];
  const given = new Map<TTSCharacter, string>();
  const open = characters.filter(({ voices }) => !voices[lang]);
  // Who can take any voice waits for those who can't.
  for (const character of [...open.filter((c) => c.gender), ...open.filter((c) => !c.gender)]) {
    const voice = character.gender
      ? (free.find(({ gender }) => gender === character.gender) ??
        free.find(({ gender }) => !gender))
      : free[0];
    if (!voice) continue;
    given.set(character, voice.id);
    free.splice(free.indexOf(voice), 1);
  }
  if (!given.size) return characters;
  return characters.map((character) => {
    const voice = given.get(character);
    return voice ? { ...character, voices: { ...character.voices, [lang]: voice } } : character;
  });
};
