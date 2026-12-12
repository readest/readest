type ChangeSnapshot = string | string[] | null;

type StagedChange = {
  directory: string;
  uuid: string;
  source: 'local' | 'calibre';
  field: 'tags' | 'metadata' | 'catalogMetadata' | 'folder' | 'copy' | 'delete' | 'append' | 'move';
  localBefore: ChangeSnapshot;
  calibreBefore: ChangeSnapshot;
  value: ChangeSnapshot;
};

type JournalEntry = StagedChange & { id: string; status: 'staged' | 'conflict' };
type Journal = {
  entries: JournalEntry[];
  snapshots: Record<string, { local: ChangeSnapshot; calibre: ChangeSnapshot }>;
};

const journalKey = 'StagedChanges';
const bookField = ({ directory, uuid, field }: StagedChange) =>
  JSON.stringify([directory, uuid, field]);

function readJournal(): Journal {
  const saved = localStorage.getItem(journalKey);
  return saved ? JSON.parse(saved) : { entries: [], snapshots: {} };
}

export function pendingCalibreTagEdits(directory: string): Set<string> {
  return new Set(
    readJournal()
      .entries.filter(
        (entry) =>
          entry.directory === directory &&
          entry.source === 'local' &&
          (entry.field === 'tags' || entry.field === 'catalogMetadata'),
      )
      .map((entry) => entry.uuid),
  );
}

export function diffStageLocalCalibre(changes: StagedChange[]): string[] {
  if (!changes.length) return [];
  const journal = readJournal();
  const staged = changes.map(
    (change): JournalEntry => ({
      ...change,
      id: crypto.randomUUID(),
      status: 'staged',
    }),
  );
  journal.entries = journal.entries
    .filter(
      (entry) =>
        !staged.some((c) => c.source === entry.source && bookField(c) === bookField(entry)),
    )
    .concat(staged);
  localStorage.setItem(journalKey, JSON.stringify(journal));
  return staged.map(({ id }) => id);
}

export function discardCalibreChanges(ids: string[]) {
  if (!ids.length) return;
  const journal = readJournal();
  journal.entries = journal.entries.filter(({ id }) => !ids.includes(id));
  localStorage.setItem(journalKey, JSON.stringify(journal));
}

export function resolveCalibreChanges(
  ids: string[],
  conflict = false,
  committed?: { tags?: string[]; catalogMetadata?: string },
) {
  if (!ids.length) return;
  const journal = readJournal();
  journal.entries = journal.entries.flatMap((entry) => {
    if (!ids.includes(entry.id)) return [entry];
    if (conflict) return [{ ...entry, status: 'conflict' }];
    const value =
      (entry.field === 'tags'
        ? committed?.tags
        : entry.field === 'catalogMetadata'
          ? committed?.catalogMetadata
          : undefined) ?? entry.value;
    journal.snapshots[bookField(entry)] = { local: value, calibre: value };
    return [];
  });
  localStorage.setItem(journalKey, JSON.stringify(journal));
}

// Within this app instance, a refresh based on a snapshot from before a
// queued tag save cannot undo the newer local edit.
let queue: Promise<unknown> = Promise.resolve();
let writeEpoch = 0;
export const calibreWriteEpoch = () => writeEpoch;

export function withCalibreMetadataLock<T>(task: () => Promise<T>, localWrite = false) {
  if (localWrite) writeEpoch++;
  const result = queue.then(task).finally(() => {
    if (localWrite) writeEpoch++;
  });
  queue = result.catch(() => {});
  return result;
}

// A launch and the foreground/import hook can arrive together in the same app.
const activeScans = new Map<string, Promise<void>>();
export function runCalibreSync(directory: string, scan: () => Promise<void>): Promise<void> {
  const active = activeScans.get(directory);
  if (active) return active;
  const running = Promise.resolve()
    .then(scan)
    .finally(() => activeScans.delete(directory));
  activeScans.set(directory, running);
  return running;
}
