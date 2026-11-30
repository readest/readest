import { computeOpdsCatalogContentId } from '@/services/sync/adapters/opdsCatalog';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import {
  canAccessOpdsArchiveHash,
  getActiveOpdsArchiveScope,
  getOpdsArchiveSource,
} from './archiveSource';

export const opdsArchiveCatalogId = (catalog: OPDSCatalog): string =>
  catalog.contentId ?? computeOpdsCatalogContentId(catalog.url);

export const findOpdsArchiveCatalog = (book: Book): OPDSCatalog | undefined => {
  const source = getOpdsArchiveSource(book);
  if (!source || !canAccessOpdsArchiveHash(book.hash, getActiveOpdsArchiveScope()))
    return undefined;
  return useSettingsStore
    .getState()
    .settings.opdsCatalogs?.find(
      (candidate) => opdsArchiveCatalogId(candidate) === source.catalogId && !candidate.disabled,
    );
};
