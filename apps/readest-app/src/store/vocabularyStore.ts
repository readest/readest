import { create } from 'zustand';
import type { AppService } from '@/types/system';
import type {
  VocabularyEntry,
  VocabularyImport,
  VocabularyOccurrence,
  VocabularyState,
} from '@/services/vocabulary/types';
import {
  addOccurrence,
  entryId,
  mergeEntries,
  normalizeWordKey,
} from '@/services/vocabulary/entry';
import {
  VOCABULARY_FILENAME,
  readVocabularyFile,
  writeVocabularyFile,
} from '@/services/vocabulary/persistence';
import { groupMembers, groupParent } from '@/services/vocabulary/groups';
import type { VocabularyMarks } from '@/services/wordlens/types';

const PERSIST_DELAY_MS = 500;

interface VocabularyStore {
  entries: Record<string, VocabularyEntry>;
  loaded: boolean;
  /**
   * Words the data file held at load (0 when missing or unreadable). Sync
   * ignores its saved cursor then, so the server can rebuild the list.
   */
  loadedCount: number;
  /** Bumped on every change, so Word Lens can re-render on it. */
  version: number;
  load(appService: AppService): Promise<void>;
  /** Save a dictionary lookup. Never moves modifiedAt of a live entry. */
  recordLookup(input: { word: string; lang: string; occurrence?: VocabularyOccurrence }): void;
  /** Whether the word is marked Learning or Mastered. */
  isMarked(word: string, lang: string): boolean;
  /** The entry id for a word, creating an empty live entry if needed; '' for no letters. */
  ensureEntry(word: string, lang: string): string;
  setState(ids: string | string[], state: VocabularyState): void;
  setHint(id: string, hint: string): void;
  /** Put a word in another word's group, sharing that group's hint. */
  groupWith(id: string, parentId: string): void;
  /** Make a word its group's parent. */
  promote(id: string): void;
  /** Take a word out of its group with a copy of the hint; `successor` replaces a parent. */
  ungroup(id: string, successor?: string): void;
  remove(ids: string | string[], successor?: string): void;
  /** Create or update many words in one change, as edits (they sync). */
  importWords(items: VocabularyImport[]): void;
  /** Merge entries pulled from the server; the result isn't pushed back. */
  applyRemote(entries: VocabularyEntry[]): void;
  /**
   * An older app deletes a parent without moving its words. End their link, or
   * looking the parent up again would bring it back with an empty hint.
   */
  leaveDeletedParents(): void;
  /** Write the list to the data file now instead of after the save delay. */
  flush(): Promise<void>;
  /** Clear `dirty` on entries unchanged since this snapshot was pushed. */
  markPushed(pushed: VocabularyEntry[]): void;
  getLearningAndMastered(lang: string): VocabularyMarks;
}

const STATE_RANK: Record<VocabularyState, number> = { none: 0, learning: 1, mastered: 2 };

let appServiceRef: AppService | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

// Writes run one at a time, each saving the list as it is when it starts, so
// a slow earlier write can never land over a newer one. Nothing is written
// until the file has been loaded: the list in memory would be partial.
let writeChain: Promise<void> = Promise.resolve();
const saveNow = (): Promise<void> => {
  const run = writeChain.then(() => {
    if (!appServiceRef || !useVocabularyStore.getState().loaded) return;
    return writeVocabularyFile(appServiceRef, Object.values(useVocabularyStore.getState().entries));
  });
  writeChain = run.catch(() => {});
  return run;
};

const schedulePersist = () => {
  if (!appServiceRef) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    saveNow().catch((err) => console.warn('[vocabulary] failed to save', err));
  }, PERSIST_DELAY_MS);
};

// modifiedAt 0: an entry made by a lookup carries no edit, so it must never
// outrank a Learning / Mastered mark or hint set on another device. Explicit
// edits stamp the current time.
// Copy an unreadable data file aside before the next save replaces it.
const keepUnreadableCopy = async (appService: AppService) => {
  try {
    const raw = await appService.readFile(VOCABULARY_FILENAME, 'Data', 'text');
    await appService.writeFile(`${VOCABULARY_FILENAME}.bak`, 'Data', raw as string);
  } catch (err) {
    console.warn('[vocabulary] could not keep a copy of the data file', err);
  }
};

const freshEntry = (word: string, lang: string, key: string, now: number): VocabularyEntry => ({
  id: entryId(lang, key),
  lang,
  key,
  word: word.trim(),
  state: 'none',
  occurrences: [],
  createdAt: now,
  modifiedAt: 0,
  deletedAt: null,
});

// modifiedAt moves only with the hint: a mark made on another device in the
// meantime still wins over a word that only changed its group.
const regroup = (
  e: VocabularyEntry,
  parent: string,
  now: number,
  hint: string | undefined,
): VocabularyEntry => ({
  ...e,
  ...(hint === e.hint ? {} : { hint, modifiedAt: now }),
  // Past the last change too, which a device with a faster clock may have made.
  group: { parent, at: Math.max(now, (e.group?.at ?? 0) + 1) },
  dirty: true,
});

/** The words that change when `parentId` leads the group and takes its hint. */
const relink = (members: VocabularyEntry[], parentId: string, hint: string | undefined) =>
  members.flatMap((e) => {
    const [parent, own] = e.id === parentId ? ['', hint] : [parentId, e.hint];
    const same = (e.group?.parent ?? '') === parent && e.hint === own;
    return same ? [] : [regroup(e, parent, Date.now(), own)];
  });

export const useVocabularyStore = create<VocabularyStore>((set, get) => {
  const marks = new WeakMap<VocabularyStore['entries'], { lang: string; value: VocabularyMarks }>();
  const put = (next: VocabularyEntry[]) => {
    set((s) => {
      const entries = { ...s.entries };
      for (const e of next) entries[e.id] = e;
      return { entries, version: s.version + 1 };
    });
    schedulePersist();
  };
  const update = (ids: string | string[], patch: (e: VocabularyEntry) => VocabularyEntry) => {
    const { entries } = get();
    const modifiedAt = Date.now();
    const next: VocabularyEntry[] = [];
    for (const id of typeof ids === 'string' ? [ids] : ids) {
      const current = entries[id];
      if (current) next.push({ ...patch(current), modifiedAt, dirty: true });
    }
    if (next.length) put(next);
  };

  return {
    entries: {},
    loaded: false,
    loadedCount: 0,
    version: 0,

    load: async (appService) => {
      appServiceRef = appService;
      if (get().loaded) return;
      let list: VocabularyEntry[] = [];
      try {
        list = await readVocabularyFile(appService);
      } catch (err) {
        console.warn('[vocabulary] unreadable data file, keeping a copy', err);
        await keepUnreadableCopy(appService);
      }
      // Saves made before the file loaded were skipped; save the merged list.
      const unsaved = Object.keys(get().entries).length > 0;
      set((s) => {
        const entries = { ...s.entries };
        // Lookups recorded before the file finished loading win the merge, and
        // a change still waiting to be pushed on either side stays pending.
        for (const e of list) {
          const cur = entries[e.id];
          if (!cur) entries[e.id] = e;
          else if (e.dirty || cur.dirty) entries[e.id] = { ...mergeEntries(e, cur), dirty: true };
          else entries[e.id] = mergeEntries(e, cur);
        }
        return { entries, loaded: true, loadedCount: list.length, version: s.version + 1 };
      });
      if (unsaved) schedulePersist();
    },

    recordLookup: ({ word, lang, occurrence }) => {
      const key = normalizeWordKey(word);
      if (!key) return;
      const now = Date.now();
      const current = get().entries[entryId(lang, key)];
      const base = current && !current.deletedAt ? current : freshEntry(word, lang, key, now);
      put([{ ...(occurrence ? addOccurrence(base, occurrence) : base), dirty: true }]);
    },

    isMarked: (word, lang) => {
      const e = get().entries[entryId(lang, normalizeWordKey(word))];
      return !!e && !e.deletedAt && e.state !== 'none';
    },

    ensureEntry: (word, lang) => {
      const key = normalizeWordKey(word);
      if (!key) return '';
      const id = entryId(lang, key);
      const current = get().entries[id];
      if (!current || current.deletedAt) {
        put([{ ...freshEntry(word, lang, key, Date.now()), dirty: true }]);
      }
      return id;
    },

    setState: (ids, state) => update(ids, (e) => ({ ...e, state })),

    setHint: (id, hint) =>
      update(id, (e) => {
        const trimmed = hint.trim();
        const { hint: _old, ...rest } = e;
        return trimmed ? { ...rest, hint: trimmed } : rest;
      }),

    groupWith: (id, parentId) => {
      const { entries } = get();
      const word = entries[id]!;
      const parent = groupParent(entries, entries[parentId]!);
      const now = Date.now();
      const hint = parent.hint ?? word.hint;
      if (hint !== parent.hint) update(parent.id, (e) => ({ ...e, hint }));
      put([regroup(word, parent.id, now, hint)]);
    },

    promote: (id) => {
      const { entries } = get();
      const word = entries[id]!;
      put(relink(groupMembers(entries, word), id, groupParent(entries, word).hint));
    },

    ungroup: (id, successor) => {
      const { entries } = get();
      const word = entries[id]!;
      const parent = groupParent(entries, word);
      const others = groupMembers(entries, word).filter((e) => e.id !== id);
      if (!others.length) return;
      const next = parent.id === id ? (successor ?? others[0]!.id) : parent.id;
      put([regroup(word, '', Date.now(), parent.hint), ...relink(others, next, parent.hint)]);
    },

    remove: (ids, successor) => {
      const { entries } = get();
      const removed = new Set(typeof ids === 'string' ? [ids] : ids);
      // Collect each affected group once, before choosing a surviving parent.
      const groups = new Map<string, VocabularyEntry[]>();
      for (const id of removed) {
        const word = entries[id];
        if (word) groups.set(groupParent(entries, word).id, []);
      }
      for (const word of Object.values(entries)) {
        if (word.deletedAt && !removed.has(word.id)) continue;
        groups.get(groupParent(entries, word).id)?.push(word);
      }
      const now = Date.now();
      const next: VocabularyEntry[] = [];
      for (const [id, members] of groups) {
        const { hint } = entries[id]!;
        const remaining = members.filter((e) => !removed.has(e.id));
        if (remaining.length) {
          const parent = removed.has(id) ? (successor ?? remaining[0]!.id) : id;
          next.push(...relink(remaining, parent, hint));
        }
        for (const word of members) {
          if (!removed.has(word.id)) continue;
          const entry = members.length > 1 ? regroup(word, '', now, hint) : word;
          const { hint: _hint, ...rest } = entry;
          next.push({
            ...rest,
            state: 'none',
            occurrences: [],
            deletedAt: now,
            modifiedAt: now,
            dirty: true,
          });
        }
      }
      if (next.length) put(next);
    },

    importWords: (items) => {
      const now = Date.now();
      const next: VocabularyEntry[] = [];
      for (const { word, lang, state, hint } of items) {
        const key = normalizeWordKey(word);
        if (!key) continue;
        const current = get().entries[entryId(lang, key)];
        const base = current && !current.deletedAt ? current : freshEntry(word, lang, key, now);
        // Imports only move a word up: a plan made before the word moved up
        // (Sync and an import running together) must not undo it.
        const raise = state && STATE_RANK[state] > STATE_RANK[base.state];
        next.push({
          ...base,
          ...(raise ? { state } : {}),
          ...(hint ? { hint } : {}),
          modifiedAt: now,
          dirty: true,
        });
      }
      if (next.length) put(next);
    },

    applyRemote: (remote) => {
      const { entries } = get();
      put(
        remote.map((r) => {
          const local = entries[r.id];
          if (!local) return r;
          const merged = mergeEntries(local, r);
          // Local changes the server hasn't seen yet still need a push.
          return local.dirty ? { ...merged, dirty: true } : merged;
        }),
      );
    },

    leaveDeletedParents: () => {
      const { entries } = get();
      const left = Object.values(entries).filter(
        (e) => !e.deletedAt && entries[e.group?.parent ?? '']?.deletedAt,
      );
      // Just past the old link, so a group chosen since on another device wins.
      if (left.length) put(left.map((e) => regroup(e, '', 0, e.hint)));
    },

    flush: () => {
      if (persistTimer) clearTimeout(persistTimer);
      persistTimer = null;
      return saveNow();
    },

    markPushed: (pushed) => {
      const { entries } = get();
      const clean = pushed
        .filter((p) => entries[p.id] === p)
        .map(({ dirty: _dirty, ...rest }) => rest);
      if (clean.length) put(clean);
    },

    getLearningAndMastered: (lang) => {
      const { entries } = get();
      const cached = marks.get(entries);
      if (cached?.lang === lang) return cached.value;
      const learning = new Map<string, string | undefined>();
      const mastered = new Set<string>();
      const grouped = new Set<string>();
      for (const e of Object.values(entries)) {
        if (e.lang !== lang || e.deletedAt) continue;
        const parent = groupParent(entries, e);
        if (e.state === 'learning') learning.set(e.key, parent.hint);
        else if (e.state === 'mastered') mastered.add(e.key);
        if (parent.id === e.id) continue;
        for (const w of [e, parent]) if (w.state === 'learning') grouped.add(w.key);
      }
      const value = { learning, mastered, grouped };
      marks.set(entries, { lang, value });
      return value;
    },
  };
});
