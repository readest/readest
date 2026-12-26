import { useEffect, useMemo, useRef, useState } from 'react';
import type { TTSCharacter } from '@/services/tts/types';
import { xrayKey } from '@/services/xray/snapshot';
import type { XRayEntity } from '@/services/xray/types';
import { getBookXRay, isXRayAvailable } from '@/services/xray/xrayService';

/** Two people can both be "the captain": one goes by the other's own name. */
const isSame = (person: XRayEntity, { name, aliases }: TTSCharacter) => {
  const [own, other] = [xrayKey(person.name), xrayKey(name)];
  return (
    [name, ...aliases].some((each) => xrayKey(each) === own) ||
    person.aliases.some((each) => xrayKey(each) === other)
  );
};

/** Who `character` is in the X-Ray, unless it could be more than one. */
export const findInXRay = (known: XRayEntity[], character: TTSCharacter) => {
  const named = known.find(({ name }) => xrayKey(name) === xrayKey(character.name));
  if (named) return named;
  const people = known.filter((person) => isSame(person, character));
  return people.length === 1 ? people[0] : undefined;
};

/** The characters the book's X-Ray has met so far, and those of them `characters` hasn't. */
export const useXRayCharacters = (
  bookKey: string,
  isShown: boolean,
  characters: TTSCharacter[],
): {
  /** Absent while the X-Ray is read, again on every visit. */
  known?: XRayEntity[];
  missing: XRayEntity[];
  /** `known`, once it is read. */
  reading: { readonly current: Promise<XRayEntity[]> };
} => {
  const [entities, setEntities] = useState<XRayEntity[]>([]);
  const [isRead, setIsRead] = useState(true);
  const reading = useRef(Promise.resolve(entities));
  useEffect(() => {
    if (!isShown || !isXRayAvailable()) return;
    let current = true;
    setIsRead(false);
    reading.current = getBookXRay(bookKey)
      .then((xray) => xray?.entities.filter(({ type }) => type === 'character') ?? [])
      .catch((err) => {
        console.warn('[TTS] could not read the X-Ray', err);
        return [];
      });
    void reading.current.then((found) => {
      if (!current) return;
      setEntities(found);
      setIsRead(true);
    });
    return () => {
      current = false;
    };
  }, [bookKey, isShown]);

  const missing = useMemo(
    () => entities.filter((person) => !characters.some((each) => isSame(person, each))),
    [entities, characters],
  );
  return { known: isRead ? entities : undefined, missing, reading };
};
