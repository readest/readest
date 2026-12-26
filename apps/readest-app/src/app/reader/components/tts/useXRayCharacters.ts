import { useEffect, useMemo, useState } from 'react';
import type { TTSCharacter } from '@/services/tts/types';
import { xrayKey } from '@/services/xray/snapshot';
import type { XRayEntity } from '@/services/xray/types';
import { getBookXRay, isXRayAvailable } from '@/services/xray/xrayService';

/** The characters the book's X-Ray has met so far, and those of them `characters` hasn't. */
export const useXRayCharacters = (
  bookKey: string,
  isShown: boolean,
  characters: TTSCharacter[],
): { known: XRayEntity[]; missing: XRayEntity[] } => {
  const [entities, setEntities] = useState<XRayEntity[]>([]);
  useEffect(() => {
    if (!isShown || !isXRayAvailable()) return;
    let current = true;
    getBookXRay(bookKey)
      .then((xray) => {
        if (current) setEntities(xray?.entities.filter(({ type }) => type === 'character') ?? []);
      })
      .catch((err) => console.warn('[TTS] could not read the X-Ray', err));
    return () => {
      current = false;
    };
  }, [bookKey, isShown]);

  const missing = useMemo(() => {
    const names = new Set(characters.map(({ name }) => xrayKey(name)));
    const all = new Set([...names, ...characters.flatMap(({ aliases }) => aliases.map(xrayKey))]);
    // Two people can both be "the captain": one of them goes by their own name.
    return entities.filter(
      ({ name, aliases }) =>
        !all.has(xrayKey(name)) && !aliases.some((alias) => names.has(xrayKey(alias))),
    );
  }, [entities, characters]);
  return { known: entities, missing };
};
