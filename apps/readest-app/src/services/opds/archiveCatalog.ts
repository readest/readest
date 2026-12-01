import { computeOpdsCatalogContentId } from '@/services/sync/adapters/opdsCatalog';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { OPDSCatalog } from '@/types/opds';
import { canAccessOpdsArchiveHash, getOpdsArchiveSource } from './archiveSource';

export const getOpdsArchiveCatalogId = (catalog: OPDSCatalog) =>
  catalog.contentId ?? computeOpdsCatalogContentId(catalog.url);

export const findOpdsArchiveCatalog = (book: Book): OPDSCatalog | undefined => {
  const source = getOpdsArchiveSource(book);
  if (!source || !canAccessOpdsArchiveHash(book.hash)) return undefined;
  return useSettingsStore
    .getState()
    .settings.opdsCatalogs?.find(
      (catalog) => !catalog.disabled && getOpdsArchiveCatalogId(catalog) === source.catalogId,
    );
};
