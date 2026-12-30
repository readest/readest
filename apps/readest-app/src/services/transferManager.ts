import { Book } from '@/types/book';
import { AppService, BaseDir } from '@/types/system';
import {
  useTransferStore,
  TransferItem,
  TransferType,
  ReplicaTransferFile,
} from '@/store/transferStore';
import { useSettingsStore } from '@/store/settingsStore';
import {
  getActiveFileSyncBackends,
  isReadestCloudStorageActive,
} from '@/services/sync/cloudSyncProvider';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { TranslationFunc } from '@/hooks/useTranslation';
import { createProgressThrottle, ProgressHandler, ProgressPayload } from '@/utils/transfer';
import { eventDispatcher } from '@/utils/event';
import { isAbsOfflineCapable, isAudiobook } from '@/utils/audiobook';
import { isMetered } from '@/utils/network';
import { isBookOrbitSyncedBook } from '@/services/bookorbit/librarySync';
import { discardDeletedDownload, getPurgeCount } from '@/services/deletedDownload';
import { ImportError } from '@/services/errors';
import { isShelfEntryHash } from '@/services/opds/types';
import { getTransferMessages } from './transferMessages';

const TRANSFER_QUEUE_KEY = 'readest_transfer_queue';
const RETRY_DELAY_BASE_MS = 2000;
// Coalesce per-chunk progress emissions to at most ~10/sec per transfer so the
// transfer-store fan-out cannot sustain a synchronous React update storm (a
// buffered download emits progress once per chunk in a microtask burst, and
// transferSpeed changes every call so the store's no-op guard cannot help)
// (Sentry READEST-2).
const PROGRESS_THROTTLE_MS = 100;
// Quota failures in a batch import arrive one per book as transfers drain;
// collapse them into one summary toast per burst instead of N identical toasts.
const QUOTA_TOAST_FLUSH_MS = 1500;

interface PersistedQueueData {
  schemaVersion?: number;
  transfers: Record<string, TransferItem>;
  isQueuePaused: boolean;
}

const QUEUE_SCHEMA_VERSION = 1;

class TransferManager {
  private static instance: TransferManager;
  private appService: AppService | null = null;
  private isProcessing = false;
  private abortControllers: Map<string, AbortController> = new Map();
  private waitingRetries = new Map<string, ReturnType<typeof setTimeout>>();
  private isInitialized = false;
  private isInitializing = false;
  private getLibrary: (() => Book[]) | null = null;
  private updateBook: ((book: Book) => Promise<void>) | null = null;
  private _: TranslationFunc | null = null;
  private settingsUnsub: (() => void) | null = null;
  private transfersUnsub: (() => void) | null = null;
  private quotaFailureCount = 0;
  private quotaToastTimer: ReturnType<typeof setTimeout> | null = null;
  private readyResolve: () => void = () => {};
  private readyPromise: Promise<void> = new Promise<void>((resolve) => {
    this.readyResolve = resolve;
  });

  private constructor() {}

  /**
   * Settings hydrate asynchronously at app start (`settings` begins as
   * `{}`); `settings.version` truthiness is the loaded signal (same
   * convention as useSync). Before hydration the provider is unknown, so
   * book uploads are deferred rather than judged — acting on unknown
   * settings could both mis-cancel and mis-allow. Replica transfers and
   * downloads are never deferred: they are not provider-gated and the
   * boot-time replica pull relies on waitUntilReady().
   */
  private isSettingsLoaded(): boolean {
    return !!useSettingsStore.getState().settings?.version;
  }

  /**
   * A Readest Cloud file is only reachable through its `books` row, and that
   * row is pushed only while Books sync is on. Uploading with it off stores
   * files no other device can ever list, while still spending quota.
   */
  isBookUploadAllowed(): boolean {
    return (
      isReadestCloudStorageActive(useSettingsStore.getState().settings) &&
      isSyncCategoryEnabled('book')
    );
  }

  private isDeferredBookUpload(t: TransferItem): boolean {
    return t.kind === 'book' && t.type === 'upload' && !this.isSettingsLoaded();
  }

  private isDeferred(t: TransferItem): boolean {
    return (
      this.isDeferredBookUpload(t) ||
      (!!t.isAutomatic && isMetered()) ||
      this.waitingRetries.has(t.id)
    );
  }

  /**
   * Cancel pending book uploads when Readest Cloud is not the selected
   * provider or Books sync is off. Idempotent (acts on pending rows only) — safe to run on
   * every processQueue pass, which also re-settles rows another window
   * or a rogue retry re-pended. Cancellation is visible ('cancelled'
   * with cancelReason 'policy'), never a silent drop.
   */
  private reconcileUploadsWithProvider(): void {
    if (!this.isSettingsLoaded() || this.isBookUploadAllowed()) return;

    const store = useTransferStore.getState();
    const gated = store
      .getPendingTransfers()
      .filter((t) => t.kind === 'book' && t.type === 'upload');
    if (gated.length === 0) return;

    gated.forEach((t) => {
      store.setTransferStatus(t.id, 'cancelled', undefined, 'policy');
    });
    console.info(
      `[cloudSync] cancelled ${gated.length} pending Readest Cloud upload(s): Readest Cloud or Books sync is off`,
    );
    this.persistQueue();
  }

  static getInstance(): TransferManager {
    if (!TransferManager.instance) {
      TransferManager.instance = new TransferManager();
    }
    return TransferManager.instance;
  }

  async initialize(
    appService: AppService,
    getLibrary: () => Book[],
    updateBook: (book: Book) => Promise<void>,
    translationFn: TranslationFunc,
  ): Promise<void> {
    if (this.isInitialized) return;
    if (this.isInitializing) return this.readyPromise;
    this.isInitializing = true;

    this.appService = appService;
    this.getLibrary = getLibrary;
    this.updateBook = updateBook;
    this._ = translationFn;
    await this.loadPersistedQueue();
    this.reconcileUploadsWithProvider();
    this.isInitialized = true;
    this.isInitializing = false;
    this.persistQueue();
    this.readyResolve();
    // Provider-owned file operations bypass this queue, but share its history.
    this.transfersUnsub?.();
    this.transfersUnsub = useTransferStore.subscribe((state, previous) => {
      // Queue jobs already persist at lifecycle boundaries. Observe only file
      // starts/settles/removals here, not every streaming progress emission.
      const changedFile =
        Object.values(state.transfers).some(
          (transfer) =>
            transfer.kind === 'file' && transfer.status !== previous.transfers[transfer.id]?.status,
        ) ||
        Object.values(previous.transfers).some(
          (transfer) => transfer.kind === 'file' && !state.transfers[transfer.id],
        );
      if (changedFile) this.persistQueue();
    });

    // Re-gate when settings hydrate or the selected provider changes.
    this.settingsUnsub?.();
    this.settingsUnsub = useSettingsStore.subscribe((state, prev) => {
      if (state.settings === prev.settings) return;
      this.reconcileUploadsWithProvider();
      this.processQueue();
    });

    // Start processing queue
    this.processQueue();
  }

  isReady(): boolean {
    return this.isInitialized && this.appService !== null;
  }

  /**
   * Resolves once `initialize()` has completed. Lets callers that need
   * to enqueue transfers (e.g., the boot-time replica pull) defer until
   * the manager is wired up — the manager only inits after the library
   * is loaded, which can lag well behind app boot.
   */
  waitUntilReady(): Promise<void> {
    return this.readyPromise;
  }

  /** For an upload or a share: retried later, a failed delete would remove the files. */
  dropBookDelete(bookHash: string): void {
    const { transfers, removeTransfer } = useTransferStore.getState();
    for (const t of Object.values(transfers)) {
      if (t.kind !== 'book' || t.bookHash !== bookHash || t.type !== 'delete') continue;
      if (t.status !== 'completed') removeTransfer(t.id);
    }
    this.persistQueue();
  }

  queueUpload(book: Book, priority: number = 10): string | null {
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }

    // ABS books stream from the server; there is no local file to upload.
    // A BookOrbit book stays out of cloud storage: the server holds the file.
    if (isAudiobook(book) || isBookOrbitSyncedBook(book)) return null;

    // Readest Cloud storage is not written to while a third-party
    // provider is selected. Before settings hydrate the entry is queued
    // and deferred; the reconcile on hydration decides its fate.
    if (this.isSettingsLoaded() && !this.isBookUploadAllowed()) {
      return null;
    }

    const store = useTransferStore.getState();

    // Check if already queued or in progress
    const existing = store.getTransferByBookHash(book.hash, 'upload');
    if (existing) {
      return existing.id;
    }

    this.dropBookDelete(book.hash);

    const transferId = store.addTransfer(book.hash, book.title, 'upload', priority);
    this.persistQueue();
    this.processQueue();
    return transferId;
  }

  queueDownload(
    book: Book,
    priority: number = 10,
    isBackground: boolean = false,
    isAutomatic?: boolean,
  ): string | null {
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }

    // ABS books stream from the server; there is no cloud file to download.
    if (isAudiobook(book)) return null;

    const store = useTransferStore.getState();

    const existing = store.getTransferByBookHash(book.hash, 'download');
    if (existing?.isAutomatic && existing.status === 'pending' && !isAutomatic) {
      store.removeTransfer(existing.id);
    } else if (existing) {
      if (existing.isAutomatic && !isAutomatic) {
        store.clearAutomatic(existing.id);
        this.persistQueue();
      }
      // One held back on mobile data may start now.
      if (existing.status === 'pending') this.processQueue();
      return existing.id;
    }

    const transferId = store.addTransfer(
      book.hash,
      book.title,
      'download',
      priority,
      isBackground,
      isAutomatic,
    );
    this.persistQueue();
    this.processQueue();
    return transferId;
  }

  /** Take the automatic downloads that still wait off the queue, except for these books. */
  dropAutomaticDownloads(wanted: string[]): void {
    const { getPendingTransfers, removeTransfer } = useTransferStore.getState();
    for (const { id, isAutomatic, bookHash } of getPendingTransfers()) {
      if (isAutomatic && !wanted.includes(bookHash)) removeTransfer(id);
    }
    this.persistQueue();
  }

  /**
   * Queue an offline download of an Audiobookshelf book's media (#6256). A
   * 'book' download row, so the shelf's cover overlay and the Transfer Queue
   * track it like any book download; executeBookTransfer routes it to the
   * ABS downloader instead of cloud storage.
   */
  queueAbsOfflineDownload(book: Book, priority: number = 10): string | null {
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }
    if (!isAbsOfflineCapable(book)) return null;

    const store = useTransferStore.getState();
    const existing = store.getTransferByBookHash(book.hash, 'download');
    if (existing) {
      return existing.id;
    }

    const transferId = store.addTransfer(book.hash, book.title, 'download', priority);
    this.persistQueue();
    this.processQueue();
    return transferId;
  }

  queueDelete(book: Book, priority: number = 10, isBackground: boolean = false): string | null {
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }

    const store = useTransferStore.getState();

    // A deleted book's upload would only fail or report a book that's gone (#9229).
    const upload = store.getTransferByBookHash(book.hash, 'upload');
    if (upload) this.cancelTransfer(upload.id);

    const existing = store.getTransferByBookHash(book.hash, 'delete');
    if (existing) {
      return existing.id;
    }

    const transferId = store.addTransfer(book.hash, book.title, 'delete', priority, isBackground);
    this.persistQueue();
    this.processQueue();
    return transferId;
  }

  queueBatchUploads(books: Book[], priority: number = 10): string[] {
    return books
      .map((book) => this.queueUpload(book, priority))
      .filter((id): id is string => id !== null);
  }

  /**
   * Of an upload and a delete of the same files, only the one asked for last
   * counts. The other leaves the queue whatever its state, or a retry or a
   * reload could run it again. If it is running, it still ends before the next
   * transfer starts.
   */
  private dropReplicaTransfer(kind: string, replicaId: string, type: TransferType): void {
    const { transfers, removeTransfer } = useTransferStore.getState();
    for (const t of Object.values(transfers)) {
      if (t.replicaKind !== kind || t.replicaId !== replicaId || t.type !== type) continue;
      if (t.status !== 'completed') removeTransfer(t.id);
    }
    this.persistQueue();
  }

  queueReplicaUpload(
    replicaKind: string,
    replicaId: string,
    displayTitle: string,
    files: ReplicaTransferFile[],
    base: BaseDir,
    opts: { priority?: number; isBackground?: boolean; reincarnation?: string } = {},
  ): string | null {
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }
    this.dropReplicaTransfer(replicaKind, replicaId, 'delete');
    const store = useTransferStore.getState();
    const existing = store.getReplicaTransfer(replicaKind, replicaId, 'upload');
    if (existing) return existing.id;

    const id = store.addReplicaTransfer(replicaKind, replicaId, displayTitle, 'upload', {
      priority: opts.priority,
      // Replica transfers are background sync by default — see the note on
      // queueReplicaDownload.
      isBackground: opts.isBackground ?? true,
      files,
      base,
      reincarnation: opts.reincarnation,
    });
    this.persistQueue();
    this.processQueue();
    return id;
  }

  queueReplicaDownload(
    replicaKind: string,
    replicaId: string,
    displayTitle: string,
    files: ReplicaTransferFile[],
    base: BaseDir,
    opts: { priority?: number; isBackground?: boolean } = {},
  ): string | null {
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }
    const store = useTransferStore.getState();
    const existing = store.getReplicaTransfer(replicaKind, replicaId, 'download');
    if (existing) return existing.id;

    const id = store.addReplicaTransfer(replicaKind, replicaId, displayTitle, 'download', {
      priority: opts.priority,
      // Replica bundles (fonts, textures, dictionaries, OPDS catalogs) sync on
      // their own schedule, not because the user asked for this file right
      // now. Toasting each one turns a fresh device into a wall of
      // notifications, so they are background — and therefore silent — unless
      // a caller explicitly opts into the foreground.
      isBackground: opts.isBackground ?? true,
      files,
      base,
    });
    this.persistQueue();
    this.processQueue();
    return id;
  }

  queueReplicaDelete(
    replicaKind: string,
    replicaId: string,
    displayTitle: string,
    filenames: string[],
    opts: { priority?: number; isBackground?: boolean } = {},
  ): string | null {
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }
    this.dropReplicaTransfer(replicaKind, replicaId, 'upload');
    const store = useTransferStore.getState();
    const existing = store.getReplicaTransfer(replicaKind, replicaId, 'delete');
    if (existing) return existing.id;

    const id = store.addReplicaTransfer(replicaKind, replicaId, displayTitle, 'delete', {
      priority: opts.priority,
      // Background by default — see the note on queueReplicaDownload.
      isBackground: opts.isBackground ?? true,
      files: filenames.map((logical) => ({ logical, lfp: '', byteSize: 0 })),
    });
    this.persistQueue();
    this.processQueue();
    return id;
  }

  cancelTransfer(transferId: string): void {
    if (useTransferStore.getState().transfers[transferId]?.kind === 'file') return;
    const controller = this.abortControllers.get(transferId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(transferId);
    }
    clearTimeout(this.waitingRetries.get(transferId));
    this.waitingRetries.delete(transferId);

    useTransferStore.getState().setTransferStatus(transferId, 'cancelled', undefined, 'user');
    this.persistQueue();
  }

  retryTransfer(transferId: string): void {
    const store = useTransferStore.getState();
    store.retryTransfer(transferId);
    this.persistQueue();
    this.processQueue();
  }

  retryAllFailed(): void {
    const store = useTransferStore.getState();
    const failed = store.getFailedTransfers();
    failed.forEach((transfer) => {
      store.retryTransfer(transfer.id);
    });
    this.persistQueue();
    this.processQueue();
  }

  pauseQueue(): void {
    useTransferStore.getState().pauseQueue();
    this.persistQueue();
  }

  resumeQueue(): void {
    useTransferStore.getState().resumeQueue();
    this.processQueue();
    this.persistQueue();
  }

  clearPending(): void {
    useTransferStore.getState().clearPending();
    this.persistQueue();
  }

  clearCompleted(): void {
    useTransferStore.getState().clearCompleted();
    this.persistQueue();
  }

  clearFailed(): void {
    useTransferStore.getState().clearFailed();
    this.persistQueue();
  }

  clearAll(): void {
    useTransferStore.getState().clearAll();
    this.persistQueue();
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessing) return;

    this.isProcessing = true;

    try {
      await this._processQueueInternal();
    } finally {
      this.isProcessing = false;
    }
  }

  private async _processQueueInternal(): Promise<void> {
    this.reconcileUploadsWithProvider();

    const store = useTransferStore.getState();

    if (store.isQueuePaused) return;

    const pending = store.getPendingTransfers().filter((t) => !this.isDeferred(t));
    const activeCount = store.getActiveTransfers().length;
    const maxConcurrent = store.maxConcurrent;

    const availableSlots = maxConcurrent - activeCount;
    if (availableSlots <= 0 || pending.length === 0) return;

    // Sort by priority (lower = higher priority) then by createdAt
    const sortedPending = [...pending].sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.createdAt - b.createdAt;
    });

    const toProcess = sortedPending.slice(0, availableSlots);

    await Promise.all(toProcess.map((transfer) => this.executeTransfer(transfer)));

    // Check if more items to process. Deferred book uploads (settings
    // not yet hydrated) don't count — re-looping on them every 100ms
    // would busy-wait; the settings subscription wakes them instead.
    const newStore = useTransferStore.getState();
    const processable = newStore.getPendingTransfers().filter((t) => !this.isDeferred(t));
    if (processable.length > 0 && !newStore.isQueuePaused) {
      setTimeout(() => this.processQueue(), 100);
    }
  }

  private async executeTransfer(transfer: TransferItem): Promise<void> {
    if (!this.appService || !this.getLibrary || !this.updateBook) {
      console.error('TransferManager not properly initialized');
      return;
    }

    const _ = this._!;
    const store = useTransferStore.getState();
    const abortController = new AbortController();
    this.abortControllers.set(transfer.id, abortController);

    store.setTransferStatus(transfer.id, 'in_progress');
    store.setActiveCount(store.getActiveTransfers().length + 1);

    const progressThrottle = createProgressThrottle((progress) => {
      const percentage = progress.total > 0 ? (progress.progress / progress.total) * 100 : 0;
      useTransferStore
        .getState()
        .updateTransferProgress(
          transfer.id,
          percentage,
          progress.progress,
          progress.total,
          progress.transferSpeed,
        );
    }, PROGRESS_THROTTLE_MS);

    const progressHandler = (progress: ProgressPayload) => {
      if (abortController.signal.aborted) return;
      progressThrottle.push(progress);
    };

    try {
      if (transfer.kind === 'replica') {
        await this.executeReplicaTransfer(transfer, progressHandler, abortController);
      } else {
        await this.executeBookTransfer(transfer, progressHandler, abortController);
      }
      // A transfer that cannot stop mid-flight must not report success once cancelled.
      if (abortController.signal.aborted) return;

      // Land the final progress value that the throttle may still be holding.
      progressThrottle.flush();
      useTransferStore.getState().setTransferStatus(transfer.id, 'completed');
      this.recordBookFile(transfer);

      const messages = getTransferMessages(transfer, _);

      if (!transfer.isBackground) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 2000,
          message: messages.success[transfer.type],
        });
      }
    } catch (error) {
      if (abortController.signal.aborted) {
        // Already cancelled, don't update status
        return;
      }

      const errorMessage = error instanceof Error ? error.message : _('Unknown error');
      const currentStore = useTransferStore.getState();
      const currentTransfer = currentStore.transfers[transfer.id];

      // Quota exhaustion is permanent for this account state; retrying
      // burns three backoff rounds per book for the same 403.
      const isQuotaError = errorMessage.includes('Insufficient storage quota');

      // A file that can't be imported is the same after another download.
      if (
        !isQuotaError &&
        !(error instanceof ImportError) &&
        currentTransfer &&
        currentTransfer.retryCount < currentTransfer.maxRetries
      ) {
        // Schedule retry with exponential backoff
        const delay = RETRY_DELAY_BASE_MS * Math.pow(2, currentTransfer.retryCount);
        currentStore.incrementRetryCount(transfer.id);
        currentStore.setTransferStatus(
          transfer.id,
          'pending',
          `Retry ${currentTransfer.retryCount + 1}/${currentTransfer.maxRetries}`,
        );

        // The queue passes over it until then: it runs again after every transfer.
        this.waitingRetries.set(
          transfer.id,
          setTimeout(() => {
            this.waitingRetries.delete(transfer.id);
            this.processQueue();
          }, delay),
        );
      } else {
        // Background work fails quietly. The success path has always honoured
        // `isBackground`; the failure path did not, so a broken replica sync
        // fired one toast per file (issue #5675 — sixteen "Failed to download
        // file" toasts for sixteen fonts). The failure is still recorded on
        // the transfer, which is what the Transfer Queue panel reads.
        if (!transfer.isBackground) {
          if (errorMessage.includes('Not authenticated')) {
            eventDispatcher.dispatch('toast', {
              type: 'error',
              message: _('Please log in to continue'),
            });
          } else if (isQuotaError) {
            this.recordQuotaFailure();
          } else {
            const errorMessages = getTransferMessages(transfer, _).failure;

            eventDispatcher.dispatch('toast', {
              type: 'error',
              message: errorMessages[transfer.type],
            });
          }
        }

        useTransferStore.getState().setTransferStatus(transfer.id, 'failed', errorMessage);
        this.recordBookFile(transfer, errorMessage);
      }
    } finally {
      // Drop any pending throttled progress + its trailing timer (a
      // failed/aborted transfer's stale progress must not fire after teardown).
      progressThrottle.cancel();
      this.abortControllers.delete(transfer.id);

      const currentStore = useTransferStore.getState();
      currentStore.setActiveCount(Math.max(0, currentStore.getActiveTransfers().length));
      this.persistQueue();

      // Continue processing
      setTimeout(() => this.processQueue(), 100);
    }
  }

  private recordQuotaFailure(): void {
    this.quotaFailureCount += 1;
    if (this.quotaToastTimer) clearTimeout(this.quotaToastTimer);
    this.quotaToastTimer = setTimeout(() => this.flushQuotaToast(), QUOTA_TOAST_FLUSH_MS);
  }

  private flushQuotaToast(): void {
    const _ = this._;
    const count = this.quotaFailureCount;
    this.quotaFailureCount = 0;
    this.quotaToastTimer = null;
    if (!count || !_) return;

    eventDispatcher.dispatch('toast', {
      type: 'error',
      message:
        count === 1
          ? _('Insufficient storage quota')
          : _('{{count}} uploads failed: insufficient storage quota', { count }),
    });
  }

  /** A book entry in the data flow log is a file that moved, never its metadata. */
  private recordBookFile(transfer: TransferItem, error?: string): void {
    if (transfer.kind !== 'book' || transfer.type === 'delete') return;
    const { bookHash, bookTitle } = transfer;
    if (isShelfEntryHash(bookHash)) {
      recordFlow({ connector: 'opds', direction: 'pull', kind: 'books', bookTitle, error });
      return;
    }
    const book = this.getLibrary!().find((b) => b.hash === transfer.bookHash);
    const provider = useTransferStore.getState().transfers[transfer.id]?.provider;
    const settings = useSettingsStore.getState().settings;
    const isAudiobook = book?.format === 'ABS';
    // With no cloud copy to fall back on, this download was the file backends' alone.
    if (
      error &&
      transfer.type === 'download' &&
      !isAudiobook &&
      !isReadestCloudStorageActive(settings)
    ) {
      for (const connector of getActiveFileSyncBackends(settings)) {
        recordFlow({
          connector,
          direction: 'pull',
          kind: 'books',
          bookTitle: transfer.bookTitle,
          error,
        });
      }
      return;
    }
    // runFileBookDownload knows which backend served the file and records it.
    if (provider && provider !== 'readest') return;
    recordFlow({
      connector: isAudiobook ? 'audiobookshelf' : 'readest-cloud',
      direction: transfer.type === 'upload' ? 'push' : 'pull',
      kind: 'books',
      bookTitle: transfer.bookTitle,
      error,
    });
  }

  private async executeBookTransfer(
    transfer: TransferItem,
    progressHandler: (p: ProgressPayload) => void,
    abortController: AbortController,
  ): Promise<void> {
    const _ = this._!;
    if (isShelfEntryHash(transfer.bookHash)) {
      const { downloadShelfEntry } = await import('@/services/opds/shelfDownload');
      const { signal } = abortController;
      const { bookHash } = transfer;
      if (!(await downloadShelfEntry(this.appService!, bookHash, progressHandler, signal))) {
        throw new Error(_('Book not found in library'));
      }
      return;
    }
    const library = this.getLibrary!();
    const book = library.find((b) => b.hash === transfer.bookHash);

    if (!book) {
      throw new Error(_('Book not found in library'));
    }
    const before = { ...book };

    if (transfer.type === 'download') {
      if (book.deletedAt) {
        this.cancelTransfer(transfer.id);
        return;
      }
      // As for an upload below, a copy keeps the download's stamps off a delete
      // made on the library entry meanwhile.
      const downloaded = { ...book };
      const purgesBefore = getPurgeCount(book.hash);
      let failure: unknown;
      try {
        await this.downloadBookFile(transfer, downloaded, progressHandler, abortController.signal);
      } catch (error) {
        failure = error;
      }
      const current = this.getLibrary!().find((b) => b.hash === book.hash);
      if (await discardDeletedDownload(this.appService!, before, current, purgesBefore)) {
        this.cancelTransfer(transfer.id);
        return;
      }
      if (failure) throw failure;
      await this.saveTransferFields(before, downloaded, [
        'downloadedAt',
        'coverDownloadedAt',
        'absDownloadedAt',
      ]);
      return;
    }

    if (transfer.type === 'upload') {
      // uploadBook clears the tombstone on the book it is given: a copy keeps it
      // from undoing a delete made on the library entry meanwhile.
      const uploaded = { ...book };
      await this.appService!.uploadBook(uploaded, progressHandler);
      uploaded.uploadedAt = Date.now();
      await this.saveTransferFields(before, uploaded, [
        'deletedAt',
        'fileSyncDeletionRequestedAt',
        'uploadedAt',
        'downloadedAt',
        'coverDownloadedAt',
      ]);
    } else if (transfer.type === 'delete') {
      await this.appService!.deleteBook(book, 'cloud');
      await this.saveTransferFields(before, book, ['uploadedAt']);
    }
  }

  private async downloadBookFile(
    transfer: TransferItem,
    book: Book,
    progressHandler: (p: ProgressPayload) => void,
    signal: AbortSignal,
  ): Promise<void> {
    if (book.format === 'ABS') {
      const { downloadAbsForOffline } = await import('@/services/audiobookshelf/offline');
      await downloadAbsForOffline(this.appService!, book, progressHandler, signal);
      if (signal.aborted) throw new Error('Download cancelled');
      book.absDownloadedAt = Date.now();
      return;
    }

    const settings = useSettingsStore.getState().settings;
    let downloaded = false;
    if (getActiveFileSyncBackends(settings).length > 0) {
      const { runFileBookDownload } = await import('@/services/sync/file/runLibrarySync');
      downloaded = await runFileBookDownload(
        { getAppService: async () => this.appService! },
        book,
        progressHandler,
        transfer.id,
      );
    }
    if (!downloaded) {
      if (!isReadestCloudStorageActive(settings)) {
        throw new Error(this._!('Failed to download book: {{title}}', { title: book.title }));
      }
      useTransferStore.getState().setTransferProvider(transfer.id, 'readest');
      await this.appService!.downloadBook(book, false, false, progressHandler);
    }
    book.downloadedAt = Date.now();
  }

  // The library entry may have changed while the transfer ran, e.g. by a page
  // turn or a delete: save only what the transfer set, on top of the current
  // entry, and leave a field alone if something else changed it (#9146, #9229).
  private async saveTransferFields(
    before: Book,
    after: Book,
    fields: (keyof Book)[],
  ): Promise<void> {
    const current = this.getLibrary!().find((b) => b.hash === after.hash) ?? after;
    const changes = Object.fromEntries(
      fields.filter((f) => current[f] === before[f]).map((f) => [f, after[f]]),
    );
    const updatedAt = Math.max(current.updatedAt, after.updatedAt);
    await this.updateBook!({ ...current, ...changes, updatedAt });
  }

  private async executeReplicaTransfer(
    transfer: TransferItem,
    progressHandler: (p: ProgressPayload) => void,
    _abortController: AbortController,
  ): Promise<void> {
    const kind = transfer.replicaKind!;
    const replicaId = transfer.replicaId!;
    const files = transfer.replicaFiles ?? [];

    if (transfer.type === 'delete') {
      await this.appService!.deleteReplicaBundle(
        kind,
        replicaId,
        files.map((f) => f.logical),
      );
      eventDispatcher.dispatch('replica-transfer-complete', {
        kind,
        replicaId,
        type: 'delete',
        filenames: files.map((f) => f.logical),
      });
      return;
    }

    if (files.length === 0) {
      throw new Error(`replica ${transfer.type} requires replicaFiles on the transfer`);
    }

    const totalBytes = files.reduce((sum, f) => sum + f.byteSize, 0) || 1;
    let bytesAlreadyDone = 0;
    const fileProgressHandler =
      (filenameSize: number): ProgressHandler =>
      (p: ProgressPayload) => {
        const fileFraction = p.total > 0 ? p.progress / p.total : 0;
        const overallTransferred = bytesAlreadyDone + filenameSize * fileFraction;
        progressHandler({
          progress: overallTransferred,
          total: totalBytes,
          transferSpeed: p.transferSpeed,
        });
      };

    if (transfer.type === 'upload') {
      const base = transfer.replicaBase!;
      for (const file of files) {
        await this.appService!.uploadReplicaFile(
          kind,
          replicaId,
          file.logical,
          file.lfp,
          base,
          fileProgressHandler(file.byteSize),
        );
        bytesAlreadyDone += file.byteSize;
      }
      eventDispatcher.dispatch('replica-transfer-complete', {
        kind,
        replicaId,
        reincarnation: transfer.replicaReincarnation,
        type: 'upload',
        files,
      });
      return;
    }

    if (transfer.type === 'download') {
      const base = transfer.replicaBase!;
      for (const file of files) {
        await this.appService!.downloadReplicaFile(
          kind,
          replicaId,
          file.logical,
          file.lfp,
          base,
          fileProgressHandler(file.byteSize),
        );
        bytesAlreadyDone += file.byteSize;
      }
      eventDispatcher.dispatch('replica-transfer-complete', {
        kind,
        replicaId,
        type: 'download',
        files,
      });
      return;
    }
  }

  private async loadPersistedQueue(): Promise<void> {
    try {
      if (typeof localStorage === 'undefined') return;

      const stored = localStorage.getItem(TRANSFER_QUEUE_KEY);
      if (!stored) return;

      const data: PersistedQueueData = JSON.parse(stored);
      const store = useTransferStore.getState();

      // Restore all transfers using the store's restore method
      // This preserves the original IDs and handles in_progress -> pending conversion
      const current = store.transfers;
      store.restoreTransfers(data.transfers, data.isQueuePaused);
      useTransferStore.setState((state) => ({ transfers: { ...state.transfers, ...current } }));
    } catch (error) {
      console.error('Failed to load transfer queue:', error);
    }
  }

  private persistQueue(): void {
    try {
      if (typeof localStorage === 'undefined') return;

      const store = useTransferStore.getState();

      // Persist all transfers including completed (for history)
      const data: PersistedQueueData = {
        schemaVersion: QUEUE_SCHEMA_VERSION,
        transfers: store.transfers,
        isQueuePaused: store.isQueuePaused,
      };

      localStorage.setItem(TRANSFER_QUEUE_KEY, JSON.stringify(data));
    } catch (error) {
      console.error('Failed to persist transfer queue:', error);
    }
  }
}

export const transferManager = TransferManager.getInstance();
