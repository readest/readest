export { syncSubscribedCatalogs } from './autoDownload';
export {
  checkFeedForNewItems,
  getAcquisitionLink,
  getEntryId,
  isSameOriginAsCatalog,
  resolveSafeHttpURL,
} from './feedChecker';
export {
  loadSubscriptionState,
  saveSubscriptionState,
  deleteSubscriptionState,
} from './subscriptionState';
export type { PendingItem, OPDSSubscriptionState, FailedEntry, SyncResult } from './types';
export { isRetryEligible } from './types';
export { downloadOPDSItem } from './download';
export { listOPDSSourceMappings, migrateOPDSCatalogMappings } from './sourceMap';
export {
  getOPDSCatalogKey,
  getVirtualBookHash,
  isVirtualOPDSBook,
  isOPDSBackedBook,
  toVirtualBook,
  fetchVirtualFeedPage,
  loadOPDSVirtualFeed,
  saveOPDSVirtualFeed,
  clearOPDSVirtualFeed,
  pruneOPDSVirtualFeeds,
} from './virtualFeed';
export type { OPDSVirtualEntry, OPDSVirtualFeedPage, OPDSVirtualFeedCache } from './virtualFeed';
