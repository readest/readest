'use client';

import clsx from 'clsx';
import dayjs from 'dayjs';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  IoAdd,
  IoBook,
  IoEllipsisVertical,
  IoEyeOff,
  IoEye,
  IoCloudDownloadOutline,
  IoLibraryOutline,
} from 'react-icons/io5';
import { MdChevronRight, MdDragIndicator } from 'react-icons/md';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import Alert from '@/components/Alert';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import { useRouter } from 'next/navigation';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { isTauriAppPlatform, isWebAppPlatform } from '@/services/environment';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useLibraryStore } from '@/store/libraryStore';
import { computeOpdsCatalogContentId } from '@/services/sync/adapters/opdsCatalog';
import { ensurePassphraseUnlocked } from '@/services/sync/passphraseGate';
import { isCredentialsSyncEnabled } from '@/services/sync/syncCategories';
import { isSyncError } from '@/libs/errors';
import { OPDSCatalog } from '@/types/opds';
import { isLanAddress } from '@/utils/network';
import { isSelfHosted } from '@/utils/access';
import { allowsSelfSignedCert } from '@/utils/tls';
import { eventDispatcher } from '@/utils/event';
import { stubTranslation as _ } from '@/utils/misc';
import { SectionTitle } from '@/components/settings/primitives';
import { deleteSubscriptionState, loadSubscriptionState } from '@/services/opds';
import { getOPDSCatalogKey, resolveSafeHttpURL } from '@/services/opds/virtualBook';
import { clearOPDSVirtualFeed } from '@/services/opds/virtualFeed';
import { deleteOPDSCatalogMappings, migrateOPDSCatalogMappings } from '@/services/opds/sourceMap';
import { useOPDSVirtualLibraryStore } from '@/store/opdsVirtualLibraryStore';
import type { OPDSSubscriptionState } from '@/services/opds/types';
import { getUnaddedPopularCatalogs, validateOPDSURL } from '../utils/opdsUtils';
import { FailedDownloadsDialog } from './FailedDownloadsDialog';
import {
  formatCustomHeadersInput,
  hasCustomHeaders,
  parseCustomHeadersInput,
} from '@/utils/customHeaders';
import ModalPortal from '@/components/ModalPortal';

const POPULAR_CATALOGS: OPDSCatalog[] = [
  {
    id: 'gutenberg',
    name: 'Project Gutenberg',
    url: 'https://m.gutenberg.org/ebooks.opds/',
    description: _("World's largest collection of free ebooks"),
    icon: '🏛️',
  },
  {
    id: 'standardebooks',
    name: 'Standard Ebooks',
    url: 'https://standardebooks.org/feeds/opds',
    description: _('Free and liberated ebooks, carefully produced for the true book lover'),
    icon: '📚',
  },
  {
    id: 'manybooks',
    name: 'ManyBooks',
    url: 'https://manybooks.net/opds/index.php',
    description: _('Over 50,000 free ebooks'),
    icon: '📖',
  },
  {
    id: 'unglue.it',
    name: 'Unglue.it',
    url: 'https://unglue.it/api/opds/',
    description: _('Free ebooks from authors who have "unglued" their books'),
    icon: '🔓',
  },
  {
    id: 'firesidefolio',
    name: 'Fireside Folio',
    url: 'https://firesidefolio.com/opds/catalog',
    description: _('Free public-domain books, comics, magazines and puzzles'),
    icon: '🔥',
  },
];

async function validateOPDSCatalog(
  url: string,
  username?: string,
  password?: string,
  customHeaders?: Record<string, string>,
  allowSelfSignedCert?: boolean,
): Promise<{ valid: boolean; error?: string }> {
  const result = await validateOPDSURL(
    url,
    username,
    password,
    isWebAppPlatform(),
    customHeaders,
    allowSelfSignedCert,
  );
  return { valid: result.isValid, error: result.error };
}

/**
 * Debounce window for the auto-download enable trigger. Toggling the switch
 * on schedules the `check-opds-subscriptions` dispatch via setTimeout;
 * toggling off within this window cancels the pending dispatch. Gives users
 * a chance to undo an accidental enable before any actual download starts.
 */
const AUTO_DOWNLOAD_DEBOUNCE_MS = 5000;

const areCustomHeadersEqual = (a?: Record<string, string>, b?: Record<string, string>): boolean => {
  const aEntries = a ? Object.entries(a) : [];
  const bEntries = b ? Object.entries(b) : [];
  if (aEntries.length !== bEntries.length) return false;
  return aEntries.every(([key, value]) => b?.[key] === value);
};

const EMPTY_NEW_CATALOG = {
  name: '',
  url: '',
  description: '',
  username: '',
  password: '',
  customHeadersInput: '',
  proxyConsent: false,
  autoDownload: false,
  showInBookshelf: false,
  bookshelfFeedUrl: '',
  allowSelfSignedCert: true,
};

interface CatalogCardProps {
  catalog: OPDSCatalog;
  subState: OPDSSubscriptionState | undefined;
  /** False when there is nothing to reorder (a single catalog); hides the handle. */
  reorderable: boolean;
  onOpen: (catalog: OPDSCatalog) => void;
  onEdit: (catalog: OPDSCatalog) => void;
  onRemove: (id: string) => void;
  /** Opens the confirmation alert rather than flipping the switch (#5746). */
  onRequestToggleAutoDownload: (id: string) => void;
  onToggleShowInBookshelf: (id: string) => void;
  onShowFailed: (id: string) => void;
}

/**
 * One "My Catalogs" card. Split out of CatalogManager because `useSortable`
 * is a hook and cannot be called from inside a `.map()` callback.
 */
function CatalogCard({
  catalog,
  subState,
  reorderable,
  onOpen,
  onEdit,
  onRemove,
  onRequestToggleAutoDownload,
  onToggleShowInBookshelf,
  onShowFailed,
}: CatalogCardProps) {
  const _ = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: catalog.id,
    disabled: !reorderable,
  });

  const lastCheckedAt = subState?.lastCheckedAt ?? 0;
  const failedCount = subState?.failedEntries.length ?? 0;
  const showSubscriptionStatus =
    catalog.autoDownload && subState && (lastCheckedAt > 0 || failedCount > 0);

  return (
    // Whole card is the browse trigger. Uses role='button' (not
    // a real <button>) because it nests other interactive
    // elements: the drag handle, 3-dot menu, auto-download toggle,
    // and failed-downloads link. Inner controls call
    // e.stopPropagation() so their clicks don't bubble.
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
        // Keep the dragged card visible, just dimmed, so the user can tell
        // which one is moving.
        opacity: isDragging ? 0.6 : 1,
      }}
      role='button'
      tabIndex={catalog.disabled ? -1 : 0}
      onClick={() => !catalog.disabled && onOpen(catalog)}
      onKeyDown={(e) => {
        if (catalog.disabled) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(catalog);
        }
      }}
      className={clsx(
        'card eink-bordered bg-base-100 border-base-200 group/card flex flex-col border transition-colors duration-150',
        'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
        isDragging && 'z-10 shadow-md',
        catalog.disabled ? 'cursor-not-allowed opacity-60' : 'hover:bg-base-300 cursor-pointer',
      )}
    >
      <div className='flex flex-1 flex-col gap-2.5 px-4 pb-2 pt-4'>
        {/* Header: drag handle + icon + name | overflow menu (Edit / Remove). */}
        <div className='flex items-start justify-between gap-2'>
          {reorderable && (
            // The handle is the only element carrying drag listeners, so the
            // rest of the card stays a plain browse target. stopPropagation on
            // the wrapper (not the button — that would clobber dnd-kit's own
            // onKeyDown) keeps handle clicks and Space/arrow keys from also
            // browsing the catalog.
            <div
              className='-ms-1.5 -mt-1 shrink-0'
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              {/* Sized to match the 3-dot menu trigger rather than carrying
                  `touch-target`: that class inflates the hit area to 44px via
                  a ::before, which here would bleed an invisible dead zone
                  over the catalog name and swallow taps meant to browse. */}
              <button
                type='button'
                className='text-base-content/45 hover:bg-base-200 hover:text-base-content focus-visible:ring-base-content/15 flex h-7 w-7 cursor-grab touch-none items-center justify-center rounded-md transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 active:cursor-grabbing'
                {...attributes}
                {...listeners}
                aria-label={_('Drag to reorder')}
                title={_('Drag to reorder')}
              >
                <MdDragIndicator className='h-4 w-4' />
              </button>
            </div>
          )}
          <h4 className='flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold'>
            {catalog.icon && <span className='shrink-0'>{catalog.icon}</span>}
            <span className='truncate' dir='auto'>
              {catalog.name}
            </span>
          </h4>
          {/* stopPropagation on the trigger wrapper so opening
              the menu doesn't also browse the catalog.
              The Dropdown component itself handles floating the
              menu via daisyui's `.dropdown .dropdown-content`
              position:absolute rule — don't add !relative here
              or the menu inlines into the card layout. */}
          <div
            className='-me-1.5 -mt-1 shrink-0'
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Dropdown
              label={_('Catalog actions')}
              className='dropdown-bottom dropdown-end'
              buttonClassName='text-base-content/55 hover:bg-base-200 hover:text-base-content focus-visible:ring-base-content/15 flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2'
              toggleButton={<IoEllipsisVertical className='h-4 w-4' />}
            >
              <Menu className='dropdown-content no-triangle border-base-300 z-20 mt-1 min-w-[8rem] rounded-lg border shadow-lg'>
                <MenuItem noIcon transient label={_('Edit')} onClick={() => onEdit(catalog)} />
                <MenuItem
                  noIcon
                  transient
                  label={_('Remove')}
                  onClick={() => onRemove(catalog.id)}
                />
              </Menu>
            </Dropdown>
          </div>
        </div>

        {/* Description (optional) — single line in My Catalogs
            to keep cards compact and consistent in height
            regardless of description length. */}
        {catalog.description && (
          <p className='text-base-content/70 line-clamp-1 text-xs leading-relaxed'>
            {catalog.description}
          </p>
        )}

        {/* URL — quieter, mono-ish */}
        <p
          className='text-base-content/55 truncate text-[11px] rtl:text-right'
          title={catalog.url}
          dir='ltr'
        >
          {catalog.url}
        </p>

        {/* Auto-download row — label and toggle live in a SAME
            flex line (items-center → vertically centered with
            each other). Subline sits beneath as a sibling.
            The subline always renders (with &nbsp; placeholder
            when no status data) so the row's total height stays
            constant — toggling AD on/off or sync-status data
            arriving via opds-sync-complete never shifts the
            card. Browse is the whole-card click; stopPropagation
            on the label so toggling doesn't also browse. */}
        <div className='mt-auto flex flex-col gap-1'>
          <label
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className={clsx(
              'flex items-center justify-between gap-2',
              catalog.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
            )}
          >
            <span className='text-base-content/80 inline-flex items-center gap-1.5 text-xs'>
              <IoLibraryOutline className='h-3.5 w-3.5' />
              {_('Show in bookshelf')}
            </span>
            <input
              type='checkbox'
              className='toggle toggle-sm toggle-primary shrink-0'
              checked={!!catalog.showInBookshelf}
              disabled={!!catalog.disabled}
              onChange={() => onToggleShowInBookshelf(catalog.id)}
            />
          </label>
          <label
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className={clsx(
              'flex items-center justify-between gap-2',
              catalog.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
            )}
          >
            <span className='text-base-content/80 inline-flex items-center gap-1.5 text-xs'>
              <IoCloudDownloadOutline className='h-3.5 w-3.5' />
              {_('Auto-download')}
            </span>
            <input
              type='checkbox'
              className='toggle toggle-sm toggle-primary shrink-0'
              checked={!!catalog.autoDownload}
              disabled={!!catalog.disabled}
              onChange={() => onRequestToggleAutoDownload(catalog.id)}
            />
          </label>
          <span className='text-base-content/55 truncate text-[11px] leading-tight'>
            {showSubscriptionStatus ? (
              <>
                {lastCheckedAt > 0 && (
                  <span>
                    {_('Last synced {{when}}', {
                      when: dayjs(lastCheckedAt).fromNow(),
                    })}
                  </span>
                )}
                {failedCount > 0 && (
                  <>
                    {lastCheckedAt > 0 && <span aria-hidden> · </span>}
                    <button
                      type='button'
                      onClick={(e) => {
                        e.stopPropagation();
                        onShowFailed(catalog.id);
                      }}
                      className='text-error hover:underline'
                    >
                      {_('{{count}} failed', { count: failedCount })}
                    </button>
                  </>
                )}
              </>
            ) : (
              // &nbsp; reserves line-height so the row above
              // stays anchored at a consistent vertical position.
              <>&nbsp;</>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

interface CatalogManagerProps {
  /**
   * When true, the panel title block (h1 + description) is hidden because
   * the host renders its own header (e.g. SubPageHeader inside Settings →
   * Integrations). The OPDS dialog and standalone /opds page leave this off
   * so the title shows.
   */
  inSubPage?: boolean;
}

/**
 * Box size shared by the catalog manager dialog (`OPDSDialog`) and the
 * Add/Edit Catalog form it opens on top of itself. The form used to take
 * daisyUI's `modal-box` default — narrower than the manager behind it, and
 * tall enough to run off the bottom of a 1280x800 window — so both windows now
 * size from this one string. `sm:`-only: below that breakpoint each dialog
 * keeps its own full-width mobile treatment.
 */
export const CATALOG_DIALOG_BOX_CLASS =
  'sm:min-w-[520px] sm:w-3/4 sm:h-[85%] sm:max-w-(--breakpoint-sm)!';

export function CatalogManager({ inSubPage = false }: CatalogManagerProps = {}) {
  const _ = useTranslation();
  const router = useRouter();
  const { envConfig, appService } = useEnv();
  // Hydrate the store from settings on mount; all CRUD goes through it
  // so the replica-sync push fires automatically. The local `catalogs`
  // mirror tracks the visible (non-deleted) entries; we keep the
  // setState wrapper so `useEffect` consumers (subscriptions) re-fire
  // when the list changes.
  const allCatalogs = useCustomOPDSStore((s) => s.catalogs);
  const [catalogs, setCatalogs] = useState<OPDSCatalog[]>(() =>
    useCustomOPDSStore.getState().getAvailableCatalogs(),
  );
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [editingCatalogId, setEditingCatalogId] = useState<string | null>(null);
  const [newCatalog, setNewCatalog] = useState(EMPTY_NEW_CATALOG);
  const [showPassword, setShowPassword] = useState(false);
  const [urlError, setUrlError] = useState('');
  const [headerError, setHeaderError] = useState('');
  const [proxyConsentError, setProxyConsentError] = useState('');
  const [isValidating, setIsValidating] = useState(false);
  // Only surface popular catalogs the user hasn't already added; otherwise an
  // added entry would render in both sections and read as a duplicate (#4782).
  const popularCatalogs = appService?.isOnlineCatalogsAccessible
    ? getUnaddedPopularCatalogs(POPULAR_CATALOGS, catalogs)
    : [];
  const [subscriptionStates, setSubscriptionStates] = useState<
    Record<string, OPDSSubscriptionState>
  >({});
  const [failedDialogCatalogId, setFailedDialogCatalogId] = useState<string | null>(null);
  // Auto-download is a one-tap trigger for a potentially huge download, and
  // the toggle sits on a scrollable list — easy to hit by accident, worst of
  // all on slow-refreshing e-ink screens (#5746). Flipping it from the list
  // now only opens this confirmation; the switch itself never mutates.
  const [confirmAutoDownloadId, setConfirmAutoDownloadId] = useState<string | null>(null);
  const confirmAutoDownloadCatalog = confirmAutoDownloadId
    ? catalogs.find((c) => c.id === confirmAutoDownloadId)
    : undefined;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const reloadSubscriptionStates = useCallback(async () => {
    if (!appService) return;
    const eligible = catalogs.filter((c) => c.autoDownload);
    const entries = await Promise.all(
      eligible.map(async (c) => [c.id, await loadSubscriptionState(appService, c.id)] as const),
    );
    setSubscriptionStates(Object.fromEntries(entries));
  }, [appService, catalogs]);

  useEffect(() => {
    reloadSubscriptionStates();
  }, [reloadSubscriptionStates]);

  useEffect(() => {
    const handler = () => {
      reloadSubscriptionStates();
    };
    eventDispatcher.on('opds-sync-complete', handler);
    return () => eventDispatcher.off('opds-sync-complete', handler);
  }, [reloadSubscriptionStates]);
  const hasSensitiveWebOPDSInput =
    newCatalog.username.trim().length > 0 ||
    newCatalog.password.trim().length > 0 ||
    newCatalog.customHeadersInput.trim().length > 0;
  const isWebCatalogProxyWarningRequired = isWebAppPlatform() && hasSensitiveWebOPDSInput;

  // Hydrate from settings + persist when the store mutates. Loading
  // happens once per mount; the store handles backfilling contentId
  // for legacy entries.
  useEffect(() => {
    void useCustomOPDSStore.getState().loadCustomOPDSCatalogs(envConfig);
  }, [envConfig]);

  // Surface the latest store state into the local mirror used by
  // subscriptions / dialog rendering. Goes through getAvailableCatalogs so
  // the rendered order is the store's display order — drag-to-reorder stamps
  // sortOrder against exactly this sequence, so the two must not diverge.
  useEffect(() => {
    setCatalogs(useCustomOPDSStore.getState().getAvailableCatalogs());
  }, [allCatalogs]);

  // Persist via the store (settings + replica push), then update local
  // mirror. Replica sync fan-out happens inside the store mutators.
  const persistMutation = () => {
    void useCustomOPDSStore.getState().saveCustomOPDSCatalogs(envConfig);
  };

  const handleAddCatalog = async () => {
    if (!newCatalog.name || !newCatalog.url) return;

    const parsedHeaders = parseCustomHeadersInput(newCatalog.customHeadersInput);
    if (parsedHeaders.error) {
      setHeaderError(parsedHeaders.error);
      return;
    }

    const urlLower = newCatalog.url.trim().toLowerCase();
    if (!urlLower.startsWith('http://') && !urlLower.startsWith('https://')) {
      setUrlError(_('URL must start with http:// or https://'));
      return;
    }

    if (
      process.env['NODE_ENV'] === 'production' &&
      isWebAppPlatform() &&
      !isSelfHosted() &&
      isLanAddress(newCatalog.url)
    ) {
      setUrlError(_('Adding LAN addresses is not supported in the web app version.'));
      return;
    }

    if (isWebCatalogProxyWarningRequired && !newCatalog.proxyConsent) {
      setProxyConsentError(
        _(
          'Please confirm that this OPDS connection will be proxied through Readest servers on the web app before continuing.',
        ),
      );
      return;
    }

    setIsValidating(true);
    setUrlError('');
    setHeaderError('');
    setProxyConsentError('');

    try {
      const validation = await validateOPDSCatalog(
        newCatalog.url,
        newCatalog.username || undefined,
        newCatalog.password || undefined,
        parsedHeaders.headers,
        newCatalog.allowSelfSignedCert,
      );

      if (!validation.valid) {
        setUrlError(validation.error || _('Invalid OPDS catalog. Please check the URL.'));
        return;
      }

      const customHeaders = hasCustomHeaders(parsedHeaders.headers)
        ? parsedHeaders.headers
        : undefined;

      // If the user provided credentials, unlock (or set up) the sync
      // passphrase BEFORE saving. The crypto middleware drops creds
      // from the push when the session is locked, so this gate is what
      // turns the credentials into actual cross-device sync. User
      // cancel = save proceeds without sync (the catalog still works
      // locally with the entered creds).
      //
      // Skip the prompt entirely when credentials sync is disabled — in
      // that mode the creds stay device-local by design and never need
      // the passphrase, so prompting would be both pointless and
      // confusing (Settings → Sync → Credentials toggle).
      const hasCredentials = !!(newCatalog.username || newCatalog.password);
      if (hasCredentials && isCredentialsSyncEnabled()) {
        try {
          await ensurePassphraseUnlocked();
        } catch (err) {
          if (!(isSyncError(err) && err.code === 'NO_PASSPHRASE')) {
            // Surface unexpected errors; cancel-by-user is silent.
            setUrlError(err instanceof Error ? err.message : String(err));
            return;
          }
          // User cancelled the prompt — save locally without encrypted sync.
        }
      }

      const trimmedFeedUrl = newCatalog.bookshelfFeedUrl.trim();
      if (trimmedFeedUrl && !resolveSafeHttpURL(trimmedFeedUrl, newCatalog.url)) {
        setUrlError(_('Invalid OPDS catalog. Please check the URL.'));
        return;
      }
      if (editingCatalogId) {
        const previous = useCustomOPDSStore.getState().getCatalog(editingCatalogId);
        const oldCatalogKey = previous ? getOPDSCatalogKey(previous) : undefined;
        const nextContentId =
          previous && newCatalog.url !== previous.url
            ? computeOpdsCatalogContentId(newCatalog.url)
            : previous?.contentId;
        const newCatalogKey = previous ? nextContentId || previous.id : undefined;
        const catalogKeyChanged = Boolean(
          oldCatalogKey && newCatalogKey && oldCatalogKey !== newCatalogKey,
        );
        const nextUsername = newCatalog.username || undefined;
        const nextPassword = newCatalog.password || undefined;
        const nextBookshelfFeedUrl =
          trimmedFeedUrl || (previous?.bookshelfFeedUrl !== undefined ? '' : undefined);
        const shouldClearVirtualFeed =
          !!previous &&
          (!newCatalog.showInBookshelf ||
            (previous.bookshelfFeedUrl || '') !== trimmedFeedUrl ||
            previous.url !== newCatalog.url ||
            (previous.username || undefined) !== nextUsername ||
            (previous.password || undefined) !== nextPassword ||
            !areCustomHeadersEqual(previous.customHeaders, customHeaders) ||
            allowsSelfSignedCert(previous) !== newCatalog.allowSelfSignedCert);

        if (catalogKeyChanged && oldCatalogKey && newCatalogKey) {
          const conflictingCatalog = useCustomOPDSStore
            .getState()
            .catalogs.find(
              (c) =>
                c.id !== editingCatalogId && !c.deletedAt && getOPDSCatalogKey(c) === newCatalogKey,
            );
          if (conflictingCatalog) {
            setUrlError(_('A catalog with this URL already exists'));
            return;
          }
          let migratedMappings = false;
          if (appService) {
            await migrateOPDSCatalogMappings(appService, oldCatalogKey, newCatalogKey);
            migratedMappings = true;
          }
          const previousAffectedBooks = useLibraryStore
            .getState()
            .library.filter((book) => book.opdsSource?.catalogId === oldCatalogKey);
          const previousBooksByHash = new Map(
            previousAffectedBooks.map((book) => [book.hash, book]),
          );
          const affectedBooks = previousAffectedBooks.map((book) => ({
            ...book,
            opdsSource: {
              ...book.opdsSource!,
              catalogId: newCatalogKey,
            },
          }));
          if (affectedBooks.length > 0) {
            try {
              await useLibraryStore.getState().updateBooks(envConfig, affectedBooks);
            } catch (error) {
              const currentLibrary = useLibraryStore.getState().library;
              useLibraryStore.getState().setLibrary(
                currentLibrary.map((book) => {
                  const prev = previousBooksByHash.get(book.hash);
                  return prev ? { ...book, opdsSource: prev.opdsSource } : book;
                }),
              );
              if (migratedMappings && appService) {
                try {
                  await migrateOPDSCatalogMappings(appService, newCatalogKey, oldCatalogKey);
                } catch (rollbackError) {
                  console.warn(
                    '[OPDS] failed to roll back catalog mappings after updateBooks error:',
                    rollbackError,
                  );
                }
              }
              throw error;
            }
          }
        }

        useCustomOPDSStore.getState().updateCatalog(editingCatalogId, {
          name: newCatalog.name,
          url: newCatalog.url,
          description: newCatalog.description || undefined,
          username: nextUsername,
          password: nextPassword,
          customHeaders,
          autoDownload: newCatalog.autoDownload || undefined,
          showInBookshelf: newCatalog.showInBookshelf,
          bookshelfFeedUrl: nextBookshelfFeedUrl,
          allowSelfSignedCert: newCatalog.allowSelfSignedCert,
        });
        persistMutation();

        if (shouldClearVirtualFeed && oldCatalogKey) {
          const keysToClear = Array.from(
            new Set([oldCatalogKey, newCatalogKey].filter(Boolean) as string[]),
          );
          for (const keyToClear of keysToClear) {
            useOPDSVirtualLibraryStore.getState().clearCatalogFeed(keyToClear);
            if (appService) {
              try {
                await clearOPDSVirtualFeed(appService, keyToClear);
              } catch (error) {
                console.warn('[OPDS] failed to clear virtual feed:', error);
              }
            }
          }
        }
      } else {
        useCustomOPDSStore.getState().addCatalog({
          id: Date.now().toString(),
          name: newCatalog.name,
          url: newCatalog.url,
          description: newCatalog.description || undefined,
          username: newCatalog.username || undefined,
          password: newCatalog.password || undefined,
          customHeaders,
          autoDownload: newCatalog.autoDownload || undefined,
          showInBookshelf: newCatalog.showInBookshelf || undefined,
          bookshelfFeedUrl: trimmedFeedUrl || undefined,
          allowSelfSignedCert: newCatalog.allowSelfSignedCert,
        });
        persistMutation();
      }

      setNewCatalog(EMPTY_NEW_CATALOG);
      setUrlError('');
      setHeaderError('');
      setProxyConsentError('');
      setEditingCatalogId(null);
      setShowAddDialog(false);
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsValidating(false);
    }
  };

  const handleEditCatalog = (catalog: OPDSCatalog) => {
    setNewCatalog({
      name: catalog.name,
      url: catalog.url,
      description: catalog.description || '',
      username: catalog.username || '',
      password: catalog.password || '',
      customHeadersInput: formatCustomHeadersInput(catalog.customHeaders),
      proxyConsent: false,
      autoDownload: catalog.autoDownload || false,
      showInBookshelf: catalog.showInBookshelf || false,
      bookshelfFeedUrl: catalog.bookshelfFeedUrl || '',
      allowSelfSignedCert: allowsSelfSignedCert(catalog),
    });
    setEditingCatalogId(catalog.id);
    setShowAddDialog(true);
  };

  const handleAddPopularCatalog = (popularCatalog: OPDSCatalog) => {
    if (catalogs.some((c) => c.url === popularCatalog.url)) {
      return;
    }
    useCustomOPDSStore.getState().addCatalog({ ...popularCatalog });
    persistMutation();
  };

  const handleRemoveCatalog = (id: string) => {
    const target = useCustomOPDSStore.getState().getCatalog(id);
    useCustomOPDSStore.getState().removeCatalog(id);
    persistMutation();
    if (target) {
      const catalogKey = getOPDSCatalogKey(target);
      useOPDSVirtualLibraryStore.getState().removeCatalog(catalogKey);
      if (appService) {
        void clearOPDSVirtualFeed(appService, catalogKey).catch((error) => {
          console.warn('[OPDS] failed to clear virtual feed:', error);
        });
        void deleteOPDSCatalogMappings(appService, catalogKey).catch((error) => {
          console.warn('[OPDS] failed to delete catalog mappings:', error);
        });
      }
    }
    if (appService) {
      // Don't await — leftover state files are harmless and we don't want to
      // block UI removal if the filesystem call fails.
      void deleteSubscriptionState(appService, id);
    }
  };

  const togglingBookshelfRef = useRef<Set<string>>(new Set());

  const handleToggleShowInBookshelf = async (id: string) => {
    if (togglingBookshelfRef.current.has(id)) return;
    togglingBookshelfRef.current.add(id);
    try {
      const target = useCustomOPDSStore.getState().getCatalog(id);
      if (!target) return;
      const nextEnabled = !target.showInBookshelf;
      useCustomOPDSStore.getState().updateCatalog(id, {
        showInBookshelf: nextEnabled,
      });
      persistMutation();
      if (!nextEnabled) {
        const catalogKey = getOPDSCatalogKey(target);
        useOPDSVirtualLibraryStore.getState().removeCatalog(catalogKey);
        if (appService) {
          try {
            await clearOPDSVirtualFeed(appService, catalogKey);
          } catch (error) {
            console.warn('[OPDS] failed to clear virtual feed:', error);
          }
        }
      }
    } finally {
      togglingBookshelfRef.current.delete(id);
    }
  };

  // Per-catalog pending timeouts for the debounced auto-download trigger.
  // Each catalog's enable schedules its own timer; toggling off cancels just
  // that catalog's pending dispatch (other catalogs' timers are untouched).
  const pendingAutoDownloadTimeouts = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Clear any pending auto-download timers when the panel unmounts so we
  // don't fire dispatches against a torn-down React tree.
  useEffect(() => {
    const timeouts = pendingAutoDownloadTimeouts.current;
    return () => {
      timeouts.forEach(clearTimeout);
      timeouts.clear();
    };
  }, []);

  const handleToggleAutoDownload = (id: string) => {
    const target = useCustomOPDSStore.getState().getCatalog(id);
    if (!target) return;
    const wasEnabled = !!target.autoDownload;
    useCustomOPDSStore.getState().updateCatalog(id, { autoDownload: !wasEnabled });
    persistMutation();

    // Cancel any pending sync trigger for this catalog — covers both:
    //   - rapid on/off toggles (user clicked by accident, reverted in time)
    //   - on → off → on (a fresh debounce window starts on the next enable)
    const pending = pendingAutoDownloadTimeouts.current.get(id);
    if (pending) {
      clearTimeout(pending);
      pendingAutoDownloadTimeouts.current.delete(id);
    }

    // When enabling, schedule the sync after the debounce window. If the user
    // toggles off again within the window, the cancel above intercepts the
    // dispatch so no download starts.
    if (!wasEnabled) {
      const timeoutId = setTimeout(() => {
        pendingAutoDownloadTimeouts.current.delete(id);
        eventDispatcher.dispatch('check-opds-subscriptions');
      }, AUTO_DOWNLOAD_DEBOUNCE_MS);
      pendingAutoDownloadTimeouts.current.set(id, timeoutId);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = catalogs.map((c) => c.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    useCustomOPDSStore.getState().reorderCatalogs(arrayMove(ids, from, to));
    persistMutation();
  };

  const handleOpenCatalog = (catalog: OPDSCatalog) => {
    const params = new URLSearchParams({ url: catalog.url });
    params.set('id', catalog.id);
    // When opened from inside Settings → Integrations → OPDS Catalogs,
    // tag the URL so the browser's close handler can return us here
    // instead of falling back to the standalone library OPDS dialog.
    if (inSubPage) {
      params.set('from', 'settings-integrations');
    }
    router.push(`/opds?${params.toString()}`);
  };

  const handleCloseDialog = () => {
    setShowAddDialog(false);
    setNewCatalog(EMPTY_NEW_CATALOG);
    setUrlError('');
    setHeaderError('');
    setProxyConsentError('');
    setShowPassword(false);
    setEditingCatalogId(null);
  };

  return (
    <div className='container max-w-2xl'>
      {!inSubPage && (
        <div className='mb-8'>
          <h1 className='mb-1.5 text-lg font-semibold tracking-tight'>{_('OPDS Catalogs')}</h1>
          <p className='text-base-content/70 text-sm leading-relaxed'>
            {_('Browse and download books from online catalogs')}
          </p>
        </div>
      )}

      {/* My Catalogs */}
      <section className='mb-10 text-base'>
        <div className='mb-3 flex items-center justify-between'>
          <SectionTitle>{_('My Catalogs')}</SectionTitle>
          <button
            onClick={() => setShowAddDialog(true)}
            className='eink-bordered border-base-200 hover:border-base-300 hover:bg-base-200/60 focus-visible:ring-base-content/15 inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2'
          >
            <IoAdd className='h-4 w-4' />
            {_('Add Catalog')}
          </button>
        </div>

        {catalogs.length === 0 ? (
          <div className='eink-bordered border-base-300 rounded-lg border-2 border-dashed p-12 text-center'>
            <IoBook className='text-base-content/40 mx-auto mb-4 h-12 w-12' />
            <h3 className='mb-2 font-semibold'>{_('No catalogs yet')}</h3>
            <p className='text-base-content/70 mb-4 text-sm'>
              {_('Add your first OPDS catalog to start browsing books')}
            </p>
            <button onClick={() => setShowAddDialog(true)} className='btn btn-primary btn-sm'>
              {_('Add Your First Catalog')}
            </button>
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            {/* rectSortingStrategy (not the vertical one) because this list is
                a two-column grid from `sm:` up. */}
            <SortableContext items={catalogs.map((c) => c.id)} strategy={rectSortingStrategy}>
              <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
                {catalogs.map((catalog) => (
                  <CatalogCard
                    key={catalog.id}
                    catalog={catalog}
                    subState={subscriptionStates[catalog.id]}
                    reorderable={catalogs.length > 1}
                    onOpen={handleOpenCatalog}
                    onEdit={handleEditCatalog}
                    onRemove={handleRemoveCatalog}
                    onRequestToggleAutoDownload={setConfirmAutoDownloadId}
                    onToggleShowInBookshelf={handleToggleShowInBookshelf}
                    onShowFailed={setFailedDialogCatalogId}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </section>

      {/* Popular Catalogs */}
      <section className={clsx('text-base', popularCatalogs.length === 0 && 'hidden')}>
        <SectionTitle className='mb-3'>{_('Popular Catalogs')}</SectionTitle>
        <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
          {popularCatalogs.map((catalog) => (
            <div
              key={catalog.id}
              className='card eink-bordered bg-base-100 border-base-200 flex flex-col border'
            >
              <div className='flex flex-1 flex-col gap-2.5 p-4'>
                <h4>
                  <button
                    type='button'
                    onClick={() => handleOpenCatalog(catalog)}
                    className='flex w-full min-w-0 items-center gap-1.5 rounded-xs text-start text-sm font-semibold transition-colors duration-150 hover:underline focus-visible:underline focus-visible:outline-hidden'
                  >
                    {catalog.icon && <span className='shrink-0'>{catalog.icon}</span>}
                    <span className='truncate' dir='auto'>
                      {catalog.name}
                    </span>
                  </button>
                </h4>
                {catalog.description && (
                  <p className='text-base-content/70 line-clamp-2 text-xs leading-relaxed'>
                    {_(catalog.description)}
                  </p>
                )}
                <div className='border-base-200 mt-auto flex items-center justify-end gap-1 border-t pt-3'>
                  <button
                    onClick={() => handleAddPopularCatalog(catalog)}
                    className='hover:bg-base-200 focus-visible:ring-base-content/15 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2'
                  >
                    <IoAdd className='h-4 w-4' />
                    {_('Add')}
                  </button>
                  <button
                    onClick={() => handleOpenCatalog(catalog)}
                    className='hover:bg-base-200 focus-visible:ring-base-content/15 inline-flex items-center gap-0.5 rounded-md px-2 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2'
                  >
                    {_('Browse')}
                    <MdChevronRight className='h-4 w-4 rtl:-scale-x-100' />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Add/Edit Catalog Dialog */}
      {showAddDialog && (
        <ModalPortal>
          <dialog className='modal modal-open'>
            <div
              className={clsx('modal-box sm:max-h-full sm:max-w-full', CATALOG_DIALOG_BOX_CLASS)}
            >
              <h3 className='mb-4 text-lg font-semibold tracking-tight'>
                {editingCatalogId ? _('Edit OPDS Catalog') : _('Add OPDS Catalog')}
              </h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAddCatalog();
                }}
                className='space-y-4'
              >
                <div className='flex flex-col'>
                  <div className='flex select-none items-center justify-between px-1 py-2'>
                    <span className='text-sm'>{_('Catalog Name')} *</span>
                  </div>
                  <input
                    type='text'
                    value={newCatalog.name}
                    onChange={(e) => setNewCatalog({ ...newCatalog, name: e.target.value })}
                    placeholder={_('My Calibre Library')}
                    className='input eink-bordered placeholder:text-sm'
                    disabled={isValidating}
                    required
                  />
                </div>

                <div className='flex flex-col'>
                  <div className='flex select-none items-center justify-between px-1 py-2'>
                    <span className='text-sm'>{_('OPDS URL')} *</span>
                  </div>
                  <input
                    type='url'
                    value={newCatalog.url}
                    onChange={(e) => {
                      setNewCatalog({ ...newCatalog, url: e.target.value });
                      setUrlError('');
                    }}
                    placeholder='https://example.com/opds'
                    dir='ltr'
                    className='input eink-bordered placeholder:text-sm rtl:text-right'
                    disabled={isValidating}
                    required
                  />
                  {urlError && (
                    <div className='flex select-none items-center justify-between px-1 py-2'>
                      <span className='text-xs text-error'>{urlError}</span>
                    </div>
                  )}
                </div>

                {isTauriAppPlatform() && (
                  <div className='flex flex-col'>
                    <label className='flex cursor-pointer select-none items-center justify-start gap-3 p-0'>
                      <input
                        type='checkbox'
                        className='toggle toggle-sm toggle-primary'
                        checked={newCatalog.allowSelfSignedCert}
                        onChange={(e) =>
                          setNewCatalog({ ...newCatalog, allowSelfSignedCert: e.target.checked })
                        }
                        disabled={isValidating}
                      />
                      <div>
                        <span className='text-sm'>{_('Allow Self-Signed Certificate')}</span>
                        <p className='text-xs'>
                          {_(
                            'Skips certificate checks for this server. Turn it off if the server has a valid certificate',
                          )}
                        </p>
                      </div>
                    </label>
                  </div>
                )}

                <div className='flex flex-col'>
                  <div className='flex select-none items-center justify-between px-1 py-2'>
                    <span className='text-sm'>{_('Username (optional)')}</span>
                  </div>
                  <input
                    type='text'
                    value={newCatalog.username}
                    onChange={(e) => {
                      setNewCatalog({ ...newCatalog, username: e.target.value });
                      setProxyConsentError('');
                    }}
                    placeholder={_('Username')}
                    className='input eink-bordered placeholder:text-sm'
                    disabled={isValidating}
                    autoComplete='username'
                  />
                </div>

                <div className='flex flex-col'>
                  <div className='flex select-none items-center justify-between px-1 py-2'>
                    <span className='text-sm'>{_('Password (optional)')}</span>
                  </div>
                  <div className='relative'>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={newCatalog.password}
                      onChange={(e) => {
                        setNewCatalog({ ...newCatalog, password: e.target.value });
                        setProxyConsentError('');
                      }}
                      placeholder={_('Password')}
                      className='input eink-bordered w-full pe-10 placeholder:text-sm'
                      disabled={isValidating}
                      autoComplete='current-password'
                    />
                    <button
                      type='button'
                      onClick={() => setShowPassword(!showPassword)}
                      className='btn btn-ghost btn-sm btn-square absolute end-1 top-1/2 -translate-y-1/2'
                      tabIndex={-1}
                    >
                      {showPassword ? (
                        <IoEyeOff className='h-4 w-4' />
                      ) : (
                        <IoEye className='h-4 w-4' />
                      )}
                    </button>
                  </div>
                </div>

                <div className='flex flex-col'>
                  <div className='flex select-none items-center justify-between px-1 py-2'>
                    <span className='text-sm'>{_('Custom Headers (optional)')}</span>
                  </div>
                  <textarea
                    value={newCatalog.customHeadersInput}
                    onChange={(e) => {
                      setNewCatalog({ ...newCatalog, customHeadersInput: e.target.value });
                      setHeaderError('');
                      setProxyConsentError('');
                    }}
                    placeholder={formatCustomHeadersInput({
                      'CF-Access-Client-Id': 'your-client-id',
                      'CF-Access-Client-Secret': 'your-client-secret',
                    })}
                    dir='ltr'
                    className='textarea eink-bordered font-mono text-sm placeholder:text-xs'
                    rows={4}
                    disabled={isValidating}
                    spellCheck={false}
                  />
                  <div className='flex select-none items-center justify-between px-1 py-2'>
                    <span className='text-xs text-base-content/60'>
                      {_('Add one header per line using "Header-Name: value".')}
                    </span>
                  </div>
                  {headerError && (
                    <div className='flex select-none items-center justify-between px-1 pb-2 pt-0'>
                      <span className='text-xs text-error'>{headerError}</span>
                    </div>
                  )}
                </div>

                {isWebCatalogProxyWarningRequired && (
                  <div className='flex flex-col border-warning/30 bg-warning/10 rounded-lg border p-4'>
                    <label className='flex cursor-pointer select-none items-start justify-start gap-3 p-0'>
                      <input
                        type='checkbox'
                        className='checkbox checkbox-sm mt-0.5'
                        checked={newCatalog.proxyConsent}
                        onChange={(e) => {
                          setNewCatalog({ ...newCatalog, proxyConsent: e.target.checked });
                          setProxyConsentError('');
                        }}
                        disabled={isValidating}
                      />
                      <span className='text-sm text-sm leading-6'>
                        {_(
                          'I understand this OPDS connection will be proxied through Readest servers on the web app. If I do not trust Readest with these credentials or headers, I should use the native app instead.',
                        )}
                      </span>
                    </label>
                    {proxyConsentError && (
                      <div className='flex select-none items-center justify-between px-0 pb-0 pt-2'>
                        <span className='text-xs text-error'>{proxyConsentError}</span>
                      </div>
                    )}
                  </div>
                )}

                <div className='flex flex-col'>
                  <div className='flex select-none items-center justify-between px-1 py-2'>
                    <span className='text-sm'>{_('Description (optional)')}</span>
                  </div>
                  <textarea
                    value={newCatalog.description}
                    onChange={(e) => setNewCatalog({ ...newCatalog, description: e.target.value })}
                    placeholder={_('A brief description of this catalog')}
                    className='textarea eink-bordered text-sm placeholder:text-sm'
                    rows={2}
                    disabled={isValidating}
                  />
                </div>

                <div className='flex flex-col gap-2'>
                  <label className='flex cursor-pointer select-none items-center justify-start gap-3 p-0'>
                    <input
                      type='checkbox'
                      className='toggle toggle-sm toggle-primary'
                      checked={newCatalog.showInBookshelf}
                      onChange={(e) =>
                        setNewCatalog({ ...newCatalog, showInBookshelf: e.target.checked })
                      }
                      disabled={isValidating}
                    />
                    <div>
                      <span className='text-sm'>{_('Show in bookshelf')}</span>
                      <p className='text-base-content/60 text-xs'>
                        {_(
                          'Display catalog books directly in your library bookshelf and download on demand',
                        )}
                      </p>
                    </div>
                  </label>
                  {newCatalog.showInBookshelf && (
                    <div className='flex flex-col ps-1'>
                      <div className='flex select-none items-center justify-between px-1 py-1'>
                        <label
                          htmlFor='opds-bookshelf-feed-url'
                          className='text-xs text-base-content/80'
                        >
                          {_('Bookshelf Feed URL (optional)')}
                        </label>
                      </div>
                      <input
                        id='opds-bookshelf-feed-url'
                        type='url'
                        value={newCatalog.bookshelfFeedUrl}
                        onChange={(e) =>
                          setNewCatalog({ ...newCatalog, bookshelfFeedUrl: e.target.value })
                        }
                        placeholder='https://example.com/opds/new'
                        dir='ltr'
                        className='input input-sm eink-bordered placeholder:text-xs rtl:text-right'
                        disabled={isValidating}
                      />
                    </div>
                  )}
                </div>

                <div className='flex flex-col'>
                  <label className='flex cursor-pointer select-none items-center justify-start gap-3 p-0'>
                    <input
                      type='checkbox'
                      className='toggle toggle-sm toggle-primary'
                      checked={newCatalog.autoDownload}
                      onChange={(e) =>
                        setNewCatalog({ ...newCatalog, autoDownload: e.target.checked })
                      }
                      disabled={isValidating}
                    />
                    <div>
                      <span className='text-sm'>{_('Auto-download new items')}</span>
                      <p className='text-base-content/60 text-xs'>
                        {_('Automatically download new publications when the app syncs')}
                      </p>
                    </div>
                  </label>
                </div>

                <div className='modal-action gap-3'>
                  <button
                    type='button'
                    onClick={handleCloseDialog}
                    disabled={isValidating}
                    className={clsx(
                      'eink-bordered',
                      'h-10 rounded-lg px-4 text-sm font-medium',
                      'text-base-content hover:bg-base-200',
                      'transition-colors duration-150',
                      'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
                      'disabled:cursor-not-allowed disabled:opacity-60',
                      'disabled:hover:bg-transparent',
                    )}
                  >
                    {_('Cancel')}
                  </button>
                  <button
                    type='submit'
                    disabled={isValidating}
                    className={clsx(
                      'btn btn-contrast',
                      'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
                      'focus-visible:ring-base-content/40 focus-visible:outline-hidden focus-visible:ring-2',
                      isValidating && 'opacity-60',
                    )}
                  >
                    {isValidating ? (
                      <>
                        <span className='loading loading-spinner loading-sm'></span>
                        {_('Validating...')}
                      </>
                    ) : editingCatalogId ? (
                      _('Save Changes')
                    ) : (
                      _('Add Catalog')
                    )}
                  </button>
                </div>
              </form>
            </div>
          </dialog>
        </ModalPortal>
      )}

      {confirmAutoDownloadCatalog && (
        <ModalPortal>
          <Alert
            title={
              confirmAutoDownloadCatalog.autoDownload
                ? _('Stop auto-downloading from “{{name}}”?', {
                    name: confirmAutoDownloadCatalog.name,
                  })
                : _('Auto-download from “{{name}}”?', { name: confirmAutoDownloadCatalog.name })
            }
            message={
              confirmAutoDownloadCatalog.autoDownload
                ? _(
                    'New publications from this catalog will no longer be downloaded automatically.',
                  )
                : _(
                    'Readest will automatically download every new publication from this catalog when the app syncs. This may download a large number of books.',
                  )
            }
            confirmLabel={confirmAutoDownloadCatalog.autoDownload ? _('Turn Off') : _('Enable')}
            confirmButtonClassName={
              confirmAutoDownloadCatalog.autoDownload ? 'btn-contrast' : 'btn-warning'
            }
            onCancel={() => setConfirmAutoDownloadId(null)}
            onConfirm={() => {
              handleToggleAutoDownload(confirmAutoDownloadCatalog.id);
              setConfirmAutoDownloadId(null);
            }}
          />
        </ModalPortal>
      )}

      {failedDialogCatalogId && (
        <FailedDownloadsDialog
          catalogId={failedDialogCatalogId}
          catalogName={catalogs.find((c) => c.id === failedDialogCatalogId)?.name ?? ''}
          onClose={() => {
            setFailedDialogCatalogId(null);
            // The dialog mutates failedEntries / knownEntryIds — refresh the
            // status row so changes are visible without waiting for a sync.
            reloadSubscriptionStates();
          }}
        />
      )}
    </div>
  );
}
