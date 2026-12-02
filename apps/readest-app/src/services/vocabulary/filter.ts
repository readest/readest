import type { VocabularyEntry, VocabularyState } from './types';

export interface VocabularyFilter {
  state?: VocabularyState;
  bookHashes?: ReadonlySet<string>;
  lang?: string;
  query?: string;
}

/** When the word was last looked up (or created, for a word never looked up). */
export const lastSeen = (e: VocabularyEntry) => e.occurrences[0]?.at ?? e.createdAt;

export type VocabularySort = 'recent' | 'occurrences' | 'newest' | 'oldest' | 'az' | 'za';

const compareEntries: Record<VocabularySort, (a: VocabularyEntry, b: VocabularyEntry) => number> = {
  recent: (a, b) => lastSeen(b) - lastSeen(a),
  occurrences: (a, b) => b.occurrences.length - a.occurrences.length || lastSeen(b) - lastSeen(a),
  // One Anki import gives every word the same createdAt.
  newest: (a, b) => b.createdAt - a.createdAt || a.word.localeCompare(b.word),
  oldest: (a, b) => a.createdAt - b.createdAt || a.word.localeCompare(b.word),
  az: (a, b) => a.word.localeCompare(b.word),
  za: (a, b) => b.word.localeCompare(a.word),
};

/** Live entries matching the filter, ordered by most recent lookup by default. */
export const filterEntries = (
  entries: VocabularyEntry[],
  { state, bookHashes, lang, query }: VocabularyFilter,
  sort: VocabularySort = 'recent',
): VocabularyEntry[] => {
  const q = query?.trim().toLowerCase();
  return entries
    .filter(
      (e) =>
        !e.deletedAt &&
        (!state || e.state === state) &&
        (!lang || e.lang === lang) &&
        (!bookHashes || e.occurrences.some((o) => !!o.bookHash && bookHashes.has(o.bookHash))) &&
        (!q || e.word.toLowerCase().includes(q) || !!e.hint?.toLowerCase().includes(q)),
    )
    .sort(compareEntries[sort]);
};

interface VocabularyBook {
  hash: string;
  title: string;
  author?: string;
}

/** Books that have captured words, keyed by their original editions. */
export const listBooks = (entries: VocabularyEntry[]): VocabularyBook[] => {
  const books = new Map<string, VocabularyBook>();
  for (const e of entries) {
    if (e.deletedAt) continue;
    for (const { bookHash, bookTitle, bookAuthor } of e.occurrences) {
      if (!bookHash) continue;
      const saved = books.get(bookHash);
      if (saved && (saved.author || !bookTitle?.trim() || !bookAuthor?.trim())) continue;
      const author = bookTitle?.trim() && bookAuthor?.trim();
      books.set(bookHash, {
        hash: bookHash,
        title: bookTitle?.trim() || bookHash,
        ...(author ? { author } : {}),
      });
    }
  }
  return [...books.values()].sort((a, b) => a.title.localeCompare(b.title));
};

/** Group reimported editions in the picker while keeping their occurrence hashes. */
export const listBookGroups = (books: VocabularyBook[]) => {
  const groups = new Map<
    string,
    { id: string; title: string; author?: string; hashes: Set<string> }
  >();
  const titleCounts = new Map<string, number>();
  const normalize = (text: string) => text.normalize('NFC').toLowerCase();
  for (const { hash, title, author } of books) {
    const titleKey = normalize(title);
    const id = author ? JSON.stringify([titleKey, normalize(author)]) : hash;
    const existing = groups.get(id);
    if (existing) {
      existing.hashes.add(hash);
    } else {
      groups.set(id, { id, title, author, hashes: new Set([hash]) });
      titleCounts.set(titleKey, (titleCounts.get(titleKey) ?? 0) + 1);
    }
  }
  return [...groups.values()].map(({ id, title, author, hashes }) => ({
    id,
    label: author && (titleCounts.get(normalize(title)) ?? 0) > 1 ? `${title} · ${author}` : title,
    hashes,
  }));
};

/** The languages live words are filed under, for the language filter. */
export const listLanguages = (entries: VocabularyEntry[]): string[] => [
  ...new Set(entries.filter((e) => !e.deletedAt).map((e) => e.lang)),
];
