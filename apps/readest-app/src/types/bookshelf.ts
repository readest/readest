import type {
  LibrarySortByType,
  LibrarySecondarySortByType,
  LibraryCoverFitType,
  LibraryGroupByType,
} from './settings';
import type { ReplicaRow } from './replica';

/** 'masonry' is never stored: it comes from the View menu when a shelf renders. */
export type BookshelfLayout = 'carousel' | 'grid' | 'list' | 'masonry';
export type BookshelfFieldKind = 'text' | 'collection' | 'number' | 'date' | 'boolean';
export type BookshelfDateUnit = 'days' | 'months' | 'years';
export type BookshelfOperator =
  | 'contains'
  | 'notContains'
  | 'equals'
  | 'notEquals'
  | 'startsWith'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'withinLast'
  | 'set'
  | 'unset';
export interface BookshelfRule {
  type: 'rule';
  field: string;
  /** Retained for missing Calibre columns, so their rules remain editable. */
  kind: BookshelfFieldKind;
  operator: BookshelfOperator;
  value?: string | number | boolean;
  /** Calendar interval for the withinLast date operator. */
  unit?: BookshelfDateUnit;
}
export interface BookshelfFilterGroup {
  type: 'group';
  match: 'all' | 'any';
  children: (BookshelfRule | BookshelfFilterGroup)[];
}
export interface BookshelfSort {
  by: LibrarySortByType;
  ascending: boolean;
  thenBy: LibrarySecondarySortByType;
  thenAscending: boolean;
}
/** A list of an OPDS catalog shown as a bookshelf (#8688). */
export interface BookshelfOPDSList {
  /** The page of the catalog that lists the books. */
  url: string;
  title: string;
  /** The saved catalog whose login it needs, the same on every device. */
  catalogId?: string;
  catalogName: string;
}
export interface BookshelfDefinition {
  id: string;
  /** Empty built-in names are translated at render time. */
  name: string;
  enabled: boolean;
  layout: BookshelfLayout;
  /** Older definitions inherit the legacy library preference until edited. */
  hideCovers?: boolean;
  /** Older definitions inherit the legacy library cover sizing preference. */
  coverFit?: LibraryCoverFitType;
  /** Older definitions inherit the legacy library cover appearance. */
  skeuomorphicCovers?: boolean;
  /** Badges each book cover with its page count (#6909). */
  showPageCount?: boolean;
  /** Books without art get the neutral title panel instead of a colored cover (#7549). */
  plainPlaceholderCovers?: boolean;
  /** Grid and carousel tiles show the cover alone, edge to edge, with no title below (#7746). */
  coverOnly?: boolean;
  filters: BookshelfFilterGroup;
  /** Missing on older definitions; inherit the View menu's grouping by default. */
  useGlobalGrouping?: boolean;
  groupBy?: LibraryGroupByType;
  /** Missing on older definitions; all shelves inherit global sorting by default. */
  useGlobalSort?: boolean;
  sort: BookshelfSort;
  /** Hydrated from separate bounded replica records; never embedded in a definition. */
  manualOrder?: Record<string, string[]>;
  /** Original reorder time per scope, hydrated from item-order records. */
  manualOrderUpdatedAt?: Record<string, number>;
  customSortFallback?: BookshelfSort;
  /** Retained for older saved definitions; carousel results are no longer capped. */
  limit?: number;
  exclusive: boolean;
  includeExclusiveBooks: boolean;
  shareXRay?: boolean;
  /** Shows this list instead of library books. */
  opds?: BookshelfOPDSList;
}
export interface BookshelfReplicaRow extends ReplicaRow {
  /** Cache of a new anonymous shelf whose journal is authoritative until publication. */
  localOnly?: true;
}
export interface BookshelfState {
  rows: Record<string, BookshelfReplicaRow>;
  /** The previous library preferences have been copied into saved shelves. */
  legacySettingsMigrated?: boolean;
}
