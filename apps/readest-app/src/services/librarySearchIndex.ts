import type { Book } from '@/types/book';
import type { DatabaseRow, DatabaseService } from '@/types/database';
import type { AppService } from '@/types/system';
import { foldValue } from '@/utils/containsSearch';
import { insertRows } from '@/services/database/insertRows';

/**
 * Per-book search index/cache: `<Books>/<hash>/search.db`, beside cover.png.
 * Holds the section text extracted by the search pipeline so subsequent
 * searches (any mode, any query) never open the book file, unzip it, or parse
 * section DOMs. The DB travels and dies with the book directory.
 *
 * Bump SEARCH_INDEX_VERSION whenever text extraction or folding changes so
 * stale caches rebuild on the next search.
 */
export const SEARCH_INDEX_VERSION = 3;

// Maximal folding (caseless + diacriticless) with the default locale: any
// occurrence under any stricter search config folds into an occurrence in
// this form, so a LIKE over the folded needle is a superset prefilter for
// contains/whole-words. The production matcher on the original text remains
// the final arbiter of matches and offsets. Turkish and Azerbaijani lowercase
// I to ı, which the default locale leaves apart from i, so ı folds to i too
// (#8393).
const FOLD_OPTIONS = { matchCase: false, matchDiacritics: false };
const foldForPrefilter = (value: string) => foldValue(value, FOLD_OPTIONS).replace(/ı/g, 'i');

type IndexAppService = Pick<AppService, 'openDatabase'>;

export interface SearchIndexMeta {
  // Size of the book file the index was built from, kept in the `updated_at`
  // column, which held book.updatedAt until every progress save made it stale
  // (#7584).
  fileSize: number;
  version: number;
  totalSections: number;
  complete: boolean;
  // Hash of the TOC the node tree was built from. The TOC can change without
  // the book file changing (nav.json enrichment via hydrateBookNav, future
  // manual TOC edits), so node freshness is tracked separately from
  // (fileSize, version).
  navHash: string;
}

export interface SearchIndexSection {
  idx: number;
  label: string;
  text: string;
}

interface MetaRow extends DatabaseRow {
  updated_at: number;
  version: number;
  total_sections: number;
  complete: number;
  nav_hash: string;
}

interface SectionRow extends DatabaseRow {
  idx: number;
  label: string;
  text: string;
}

export const openLibrarySearchDb = (
  appService: IndexAppService,
  book: Book,
): Promise<DatabaseService> =>
  appService.openDatabase('library-search', `${book.hash}/search.db`, 'Books');

export const readSearchIndexMeta = async (db: DatabaseService): Promise<SearchIndexMeta | null> => {
  const rows = await db.select<MetaRow>(
    'SELECT updated_at, version, total_sections, complete, nav_hash FROM search_meta WHERE id = 1',
  );
  const row = rows[0];
  if (!row) return null;
  return {
    fileSize: row.updated_at,
    version: row.version,
    totalSections: row.total_sections,
    complete: row.complete === 1,
    navHash: row.nav_hash,
  };
};

// Not keyed on book.updatedAt: every progress save restamps it (#7584). The
// book directory is named by the file's content hash, but a book imported in
// place is read from the user's own file, which can be edited without a new
// hash, so the file size must still match. With no local file to compare
// (`fileSize` null), the index is all there is.
export const isSearchIndexFresh = (
  meta: SearchIndexMeta | null,
  fileSize: number | null,
): boolean =>
  !!meta &&
  meta.complete &&
  meta.version === SEARCH_INDEX_VERSION &&
  (fileSize == null || meta.fileSize === fileSize);

// DELETE+INSERT rather than UPDATE: Tantivy-era wasm builds have a known
// UPDATE regression (see reedy migration notes), and rebuilds always replace.
// Index writes run one transaction at a time, across every search.db: two
// searches can hold separate handles on one connection (a native load of an
// open path returns that connection), and a BEGIN inside another one fails.
// Searches index one book at a time, so this costs them nothing.
let transactions: Promise<void> = Promise.resolve();

// One commit for many rows: each commit syncs the file, and on the web every
// commit also waits on the OPFS worker.
const inTransaction = (db: DatabaseService, work: () => Promise<void>): Promise<void> => {
  const run = transactions.then(async () => {
    await db.execute('BEGIN');
    try {
      await work();
      await db.execute('COMMIT');
    } catch (error) {
      await db.execute('ROLLBACK').catch(() => {});
      throw error;
    }
  });
  transactions = run.catch(() => {});
  return run;
};

export interface StoredSearchIndex {
  sections: Set<number>;
  nodes: number;
}

// Returns what an earlier build of the same file, version and TOC stored
// before it was interrupted (#8114): the build only needs the rest. Anything
// else starts over.
export const beginSearchIndex = async (
  db: DatabaseService,
  fileSize: number,
  totalSections: number,
  navHash: string,
): Promise<StoredSearchIndex> => {
  const meta = await readSearchIndexMeta(db);
  if (
    meta?.version === SEARCH_INDEX_VERSION &&
    meta.fileSize === fileSize &&
    meta.totalSections === totalSections &&
    meta.navHash === navHash
  ) {
    const rows = await db.select<{ idx: number }>('SELECT idx FROM search_sections');
    const [nodes] = await db.select<{ count: number }>(
      'SELECT COUNT(*) AS count FROM search_nodes',
    );
    return { sections: new Set(rows.map(({ idx }) => idx)), nodes: Number(nodes?.count ?? 0) };
  }
  await inTransaction(db, async () => {
    await db.execute('DELETE FROM search_sections');
    await db.execute('DELETE FROM search_nodes');
    await db.execute('DELETE FROM search_meta');
    await db.execute(
      'INSERT INTO search_meta (id, updated_at, version, total_sections, complete, nav_hash) VALUES (1, ?, ?, ?, 0, ?)',
      [fileSize, SEARCH_INDEX_VERSION, totalSections, navHash],
    );
  });
  return { sections: new Set(), nodes: 0 };
};

export const writeSearchIndexSections = (
  db: DatabaseService,
  sections: SearchIndexSection[],
): Promise<void> =>
  inTransaction(db, () =>
    insertRows(
      db,
      'search_sections (idx, label, text, folded)',
      sections.map(({ idx, label, text }) => {
        const folded = foldForPrefilter(text);
        return [idx, label, text, folded === text ? null : folded];
      }),
      '',
      // A section stored again (its stored copy couldn't be read, or another
      // search stored it first) replaces the old row.
      'INSERT OR REPLACE',
    ),
  );

// Turso is WAL-only (PRAGMA journal_mode = DELETE is ignored) and implements
// no auto-checkpoint (see statisticsDb), so without an explicit checkpoint
// every indexed byte stays in search.db-wal and the main file never grows
// past its 4 KB header. Fold the WAL after the build burst so the data lives
// in search.db, which file-level copy or sync of the book directory sees.
export const checkpointSearchIndex = async (db: DatabaseService): Promise<void> => {
  await db.execute('PRAGMA wal_checkpoint(TRUNCATE)').then(
    () => {},
    () => {},
  );
};

export const completeSearchIndex = async (db: DatabaseService): Promise<void> => {
  await db.execute('UPDATE search_meta SET complete = 1 WHERE id = 1');
  await checkpointSearchIndex(db);
};

export interface SearchIndexNode {
  nodeId: number;
  parentId: number | null;
  ord: number;
  depth: number;
  label: string;
  sectionStart: number;
  sectionEnd: number;
}

interface TocLikeItem {
  label: string;
  href: string;
  subitems?: TocLikeItem[];
}

// FNV-1a over the structural TOC content (labels, hrefs, nesting). Stable
// across runs; used to detect TOC changes that leave the book file untouched.
export const hashSearchToc = (toc: TocLikeItem[] | undefined): string => {
  let hash = 0x811c9dc5;
  const mix = (value: string) => {
    for (let index = 0; index < value.length; index++) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  };
  const walk = (items: TocLikeItem[]) => {
    for (const item of items) {
      mix(item.label ?? '');
      mix('\u0001');
      mix(item.href ?? '');
      mix('\u0002');
      if (item.subitems?.length) {
        mix('[');
        walk(item.subitems);
        mix(']');
      }
    }
  };
  walk(toc ?? []);
  return hash.toString(16);
};

/**
 * Flatten a book TOC into pre-order node rows with section-level spans: a
 * node spans from its own resolved section to just before the next node at
 * the same or shallower depth. Unresolvable hrefs inherit the preceding
 * node's start so the tree stays contiguous.
 */
export const buildSearchIndexNodes = (
  toc: TocLikeItem[] | undefined,
  resolveSection: (href: string) => number | undefined,
  totalSections: number,
): SearchIndexNode[] => {
  if (!toc?.length || totalSections <= 0) return [];
  const nodes: SearchIndexNode[] = [];
  const walk = (items: TocLikeItem[], parentId: number | null, depth: number) => {
    for (const [ord, item] of items.entries()) {
      const nodeId = nodes.length;
      const resolved = resolveSection(item.href);
      const previousStart = nodes.at(-1)?.sectionStart ?? 0;
      const sectionStart = Math.min(
        Math.max(resolved ?? previousStart, previousStart),
        totalSections - 1,
      );
      nodes.push({
        nodeId,
        parentId,
        ord,
        depth,
        label: item.label ?? '',
        sectionStart,
        sectionEnd: totalSections - 1,
      });
      if (item.subitems?.length) walk(item.subitems, nodeId, depth + 1);
    }
  };
  walk(toc, null, 0);
  for (const [index, node] of nodes.entries()) {
    for (let next = index + 1; next < nodes.length; next++) {
      if (nodes[next]!.depth <= node.depth) {
        node.sectionEnd = Math.max(node.sectionStart, nodes[next]!.sectionStart - 1);
        break;
      }
    }
  }
  return nodes;
};

export const writeSearchIndexNodes = (
  db: DatabaseService,
  nodes: SearchIndexNode[],
): Promise<void> =>
  inTransaction(db, async () => {
    await db.execute('DELETE FROM search_nodes');
    await insertRows(
      db,
      'search_nodes (node_id, parent_id, ord, depth, label, section_start, section_end)',
      nodes.map((node) => [
        node.nodeId,
        node.parentId,
        node.ord,
        node.depth,
        node.label,
        node.sectionStart,
        node.sectionEnd,
      ]),
    );
  });

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

export const loadSearchIndexSections = (db: DatabaseService): Promise<SearchIndexSection[]> =>
  db.select<SectionRow>('SELECT idx, label, text FROM search_sections ORDER BY idx');

/**
 * Superset prefilter for contains/whole-words: sections whose folded text
 * contains the folded needle. Sections skipped here cannot match under any
 * config; sections returned still go through the exact matcher.
 */
export const loadSearchIndexCandidates = (
  db: DatabaseService,
  query: string,
): Promise<SearchIndexSection[]> => {
  const folded = foldForPrefilter(query);
  if (!folded) return loadSearchIndexSections(db);
  return db.select<SectionRow>(
    "SELECT idx, label, text FROM search_sections WHERE COALESCE(folded, text) LIKE ? ESCAPE '\\' ORDER BY idx",
    [`%${escapeLike(folded)}%`],
  );
};
