import { getLemmaCandidates } from '@/services/dictionaries/lemmatize';
import { entryId } from './entry';
import type { VocabularyEntry } from './types';

type Entries = Record<string, VocabularyEntry>;

/**
 * The word whose hint `word` shares: its group's parent, or itself outside a
 * group. Two devices can change a group at the same time, which can leave a
 * parent with a parent of its own, or two words naming each other: every
 * member still finds the same one.
 */
export const groupParent = (entries: Entries, word: VocabularyEntry): VocabularyEntry => {
  if (!word.group?.parent) return word;
  const path = [word];
  for (;;) {
    const last = path[path.length - 1]!;
    const next = entries[last.group?.parent ?? ''];
    if (!next || next.deletedAt) return last;
    const loop = path.findIndex((e) => e.id === next.id);
    if (loop >= 0) return path.slice(loop).reduce((a, b) => (a.id < b.id ? a : b));
    path.push(next);
  }
};

/** Every live word in the group, the parent included; only `word` outside a group. */
export const groupMembers = (entries: Entries, word: VocabularyEntry): VocabularyEntry[] => {
  const { id } = groupParent(entries, word);
  return Object.values(entries).filter((e) => !e.deletedAt && groupParent(entries, e).id === id);
};

/** The word with the hint its group shares. */
export const withGroupHint = (entries: Entries, word: VocabularyEntry): VocabularyEntry => {
  const { hint } = groupParent(entries, word);
  return hint === word.hint ? word : { ...word, hint };
};

/** Whether `base` can be the base form of `word`: `run` of `ran`. */
export const isBaseForm = (base: VocabularyEntry, word: VocabularyEntry): boolean =>
  getLemmaCandidates(word.key, word.lang).includes(base.key);

/**
 * A saved word that is another form of `word`, to suggest grouping them: its
 * base form if saved, else one with the same base. The base forms are guesses
 * (`ladder` gives `lad`), so never group on this without asking.
 */
export const relatedWord = (
  entries: Entries,
  word: VocabularyEntry,
): VocabularyEntry | undefined => {
  const bases = getLemmaCandidates(word.key, word.lang);
  const base = bases.map((key) => entries[entryId(word.lang, key)]).find((e) => e && !e.deletedAt);
  if (base) return base;
  bases.push(word.key);
  return Object.values(entries).find(
    (e) =>
      !e.deletedAt &&
      e.lang === word.lang &&
      e.id !== word.id &&
      getLemmaCandidates(e.key, e.lang).some((key) => bases.includes(key)),
  );
};
