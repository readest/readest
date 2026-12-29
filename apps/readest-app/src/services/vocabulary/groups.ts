import type { VocabularyEntry } from './types';

type Entries = Record<string, VocabularyEntry>;

export const groupMembers = (entries: Entries, word: VocabularyEntry) => {
  const id = word.group?.id;
  if (!id || word.deletedAt) return [];
  return Object.values(entries).filter(
    (e) => !e.deletedAt && e.lang === word.lang && e.group?.id === id,
  );
};

export const groupParent = (members: VocabularyEntry[]) => {
  if (members.length < 2) return;
  return (
    members.find((e) => e.id === e.group?.parent) ?? members.reduce((a, b) => (a.id < b.id ? a : b))
  );
};

// Joining, promoting and editing a hint can happen independently on different devices.
export const changeGroup = (
  members: VocabularyEntry[],
  parent: VocabularyEntry,
  hint: string | undefined,
) => {
  const id = members.length > 1 ? parent.group?.id || crypto.randomUUID() : '';
  const now = members.reduce(
    (n, e) =>
      Math.max(n, (e.group?.parentAt ?? 0) + 1, (e.group?.hintAt ?? 0) + 1, (e.group?.at ?? 0) + 1),
    Date.now(),
  );
  const shared = id && parent.group?.id === id ? parent.group : undefined;
  return members.map((e) => {
    const old = id && e.group?.id === id ? e.group : undefined;
    const group = {
      id,
      at: old?.at ?? now,
      parent: id ? parent.id : '',
      parentAt: shared?.parent === parent.id ? shared.parentAt : now,
      hintAt: shared && parent.hint === hint ? shared.hintAt : now,
    };
    return { ...e, hint, group, dirty: true };
  });
};

// Resolve ties the same way on the server and client, regardless of pull order.
export const mergeGroup = (a: VocabularyEntry, b: VocabularyEntry) => {
  const x = a.group;
  const y = b.group;
  if (!x || !y || x.id !== y.id) {
    const newer = !y || (x && (x.at > y.at || (x.at === y.at && x.id < y.id))) ? a : b;
    return { group: newer.group, hint: newer.hint };
  }
  const parent =
    x.parentAt > y.parentAt || (x.parentAt === y.parentAt && x.parent >= y.parent) ? x : y;
  const hint =
    x.hintAt > y.hintAt || (x.hintAt === y.hintAt && (a.hint ?? '') >= (b.hint ?? '')) ? a : b;
  return {
    group: { ...parent, at: Math.max(x.at, y.at), hintAt: hint.group!.hintAt },
    hint: hint.hint,
  };
};

// Members can arrive in separate batches. Never advance another word's membership clock.
export const reconcileGroups = (entries: Entries) => {
  const latest = new Map<string, VocabularyEntry>();
  for (const e of Object.values(entries)) {
    if (!e.group?.id || e.deletedAt) continue;
    const key = e.lang + ':' + e.group.id;
    const prior = latest.get(key);
    latest.set(key, prior ? { ...e, ...mergeGroup(prior, e) } : e);
  }
  if (!latest.size) return;
  for (const e of Object.values(entries)) {
    if (!e.group?.id || e.deletedAt) continue;
    const shared = latest.get(e.lang + ':' + e.group.id)!;
    const group = shared.group!;
    if (
      e.hint !== shared.hint ||
      e.group.parent !== group.parent ||
      e.group.parentAt !== group.parentAt ||
      e.group.hintAt !== group.hintAt
    ) {
      entries[e.id] = { ...e, dirty: true, hint: shared.hint, group: { ...group, at: e.group.at } };
    }
  }
};
