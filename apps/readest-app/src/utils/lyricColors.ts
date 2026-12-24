// Palette for the multi-role lyric sheet.
// Bright pastel background + same-hue dark text while the run is sounding;
// dark same-hue background + pale text while it is idle.
//
// A colour is a PALETTE KEY stored on the character's `color` field. The
// assignment is made once and persisted with the character, so a book keeps
// the same colours across sessions and devices; `assignLyricColorKeys` fills
// only empty keys and never overwrites an existing choice.

export type LyricColorKey = 'red' | 'purple' | 'blue' | 'teal' | 'gold' | 'rose';

export type LyricColorPair = {
  // Sounding run (bright pastel background, dark same-hue text).
  onBg: string;
  onFg: string;
  // Idle run (dark same-hue background, pale same-hue text).
  offBg: string;
  offFg: string;
};

export const LYRIC_COLOR_PALETTE: Record<LyricColorKey, LyricColorPair> = {
  red: { onBg: '#E5736B', onFg: '#4E120E', offBg: '#452321', offFg: '#E8AAA5' },
  purple: { onBg: '#C371C4', onFg: '#321532', offBg: '#543954', offFg: '#DAB3DB' },
  blue: { onBg: '#4D97E0', onFg: '#122E49', offBg: '#213345', offFg: '#A5C7E8' },
  teal: { onBg: '#35AE8A', onFg: '#11372B', offBg: '#254139', offFg: '#ADE0D1' },
  gold: { onBg: '#D4A04A', onFg: '#4A3208', offBg: '#3E3220', offFg: '#E8C98A' },
  rose: { onBg: '#DB8AA0', onFg: '#4A1626', offBg: '#442530', offFg: '#EAC0CC' },
};

export const LYRIC_COLOR_KEYS = Object.keys(LYRIC_COLOR_PALETTE) as LyricColorKey[];

export const isLyricColorKey = (value: string | undefined): value is LyricColorKey =>
  !!value && (LYRIC_COLOR_KEYS as string[]).includes(value);

export const lyricColorPair = (key: string | undefined): LyricColorPair | null =>
  isLyricColorKey(key) ? LYRIC_COLOR_PALETTE[key] : null;

// Narration is not a character: white pill while sounding, grey while idle.
export const NARRATION_ON = { bg: '#FFFFFF', fg: '#1A1A1A' };
export const NARRATION_OFF = { bg: '#3A3A3A', fg: '#9A9A9A' };

/**
 * Assign palette keys to characters that have none, avoiding duplicates as
 * far as the palette allows. Returns a patch map (characterId -> key) for
 * only the characters that were empty; callers persist it via updateCharacter.
 * Existing valid keys are left untouched, so a reader's book keeps its colours.
 */
export const assignLyricColorKeys = (
  characters: readonly { id: string; color?: string }[],
): Record<string, LyricColorKey> => {
  const used = new Set<LyricColorKey>();
  for (const character of characters) {
    if (isLyricColorKey(character.color)) used.add(character.color);
  }
  // Fisher-Yates over a copy so assignment is uniform but never repeats a key
  // until the palette is exhausted.
  const pool = [...LYRIC_COLOR_KEYS].sort(() => Math.random() - 0.5);
  let cursor = 0;
  const patch: Record<string, LyricColorKey> = {};
  for (const character of characters) {
    if (isLyricColorKey(character.color)) continue;
    // Find the next unused key; if all are used, wrap around (duplicate).
    let key: LyricColorKey | undefined;
    for (let step = 0; step < pool.length; step += 1) {
      const candidate = pool[(cursor + step) % pool.length]!;
      if (!used.has(candidate)) {
        key = candidate;
        cursor = (cursor + step + 1) % pool.length;
        break;
      }
    }
    if (!key) {
      key = pool[cursor % pool.length]!;
      cursor = (cursor + 1) % pool.length;
    }
    used.add(key);
    patch[character.id] = key;
  }
  return patch;
};
