import { useMemo, useSyncExternalStore } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookOrbitSyncStore, useGrimmorySyncStore } from '@/store/bookSyncStore';
import { useFileSyncStore } from '@/store/fileSyncStore';
import { useHardcoverSyncStore } from '@/store/hardcoverSyncStore';
import { useReadestSyncStore } from '@/store/readestSyncStore';
import { isBookOrbitPassEnabled } from '@/services/bookorbit/notesPass';
import { isGrimmoryReadingSyncEnabled } from '@/services/grimmory/GrimmoryClient';
import { isHardcoverConnected } from '@/services/hardcover/hardcoverConnection';
import { useTranslation } from '@/hooks/useTranslation';
import { formatSyncTimeFromNow } from '@/utils/time';
import {
  cloudProviderDisplayName,
  isReadestCloudEnabled,
  settingsKeyForBackend,
  type CloudSyncProviderKind,
} from '@/services/sync/cloudSyncProvider';
import {
  getLastReadingSyncAt,
  readFlowState,
  subscribeFlowState,
} from '@/services/sync/dataFlow/log';
import { getReadyFileSyncBackends } from '@/services/sync/file/runLibrarySync';

/** One enabled provider's health, for a per-provider breakdown. */
export interface CloudSyncProviderStatus {
  kind: CloudSyncProviderKind | 'hardcover' | 'bookorbit' | 'grimmory';
  /** Product name — deliberately untranslated. */
  name: string;
  /** Newest successful sync for this provider, or 0 when it never synced. */
  lastSyncedAt: number;
  syncing: boolean;
  failed: boolean;
}

export interface CloudSyncStatus {
  /** Providers that can ACTUALLY sync right now, Readest Cloud first. */
  providers: CloudSyncProviderStatus[];
  /** True while any provider is mid-run. */
  syncing: boolean;
  /** True when a provider's last run ended in a terminal error. */
  failed: boolean;
  /** Newest successful sync across every enabled provider, or 0. */
  lastSyncedAt: number;
  /**
   * True when nothing here can sync until the user signs in — Readest Cloud is
   * a selected provider and there is no account. With a third-party backend
   * configured, sync works signed out and this stays false. It is also false
   * when NO provider can run at all (e.g. Google Drive selected but its web
   * token expired): signing in would not help, and that provider's own settings
   * row already shows a Reconnect CTA.
   */
  needsSignIn: boolean;
  /** Ready-to-render status line for a menu row. */
  label: string;
}

/**
 * Sync health across every provider the user actually selected (#5062), shared
 * by the library Settings menu and the reader's View menu.
 *
 * It exists because the reader menu used to read ONLY Readest Cloud's per-book
 * stamps, so a user syncing exclusively through WebDAV / iCloud / Drive / S3
 * was told "Never synced" — or, with no Readest account at all, "Sign in to
 * Sync" — while their sync was working perfectly (#5910). Both surfaces now
 * answer that question the same way, from one place.
 *
 * `nativeLastSyncedAt` is Readest Cloud's own "last synced" for the calling
 * surface, ungated: the per-book config/notes stamps in the reader, the global
 * cursors in the library. Gating it on whether Readest Cloud is actually
 * enabled is this hook's job, since those cursors freeze rather than reset when
 * the user turns the native channels off — a stale value would otherwise report
 * a disabled provider as recently synced.
 *
 * KOSync is deliberately absent: it keeps no `lastSyncedAt`, so it has nothing
 * to contribute to a timestamp. The reader's manual action still pokes it.
 *
 * `bookKey` scopes the status to one open book, which adds Hardcover, BookOrbit
 * and Grimmory: they sync reading book by book. It also adds whether Readest Cloud syncs that book
 * right now, and how it went: the stamps only move when something new came in.
 */
export const useCloudSyncStatus = (nativeLastSyncedAt = 0, bookKey?: string): CloudSyncStatus => {
  const _ = useTranslation();
  const { user } = useAuth();
  const settings = useSettingsStore((state) => state.settings);
  const fileSyncByKind = useFileSyncStore((state) => state.byKind);
  const fileSyncLastError = useFileSyncStore((state) => state.lastErrorByKind);
  const hardcoverSync = useHardcoverSyncStore((state) =>
    bookKey ? state.byBook[bookKey] : undefined,
  );
  const bookOrbitSync = useBookOrbitSyncStore((state) =>
    bookKey ? state.byBook[bookKey] : undefined,
  );
  const grimmorySync = useGrimmorySyncStore((state) =>
    bookKey ? state.byBook[bookKey] : undefined,
  );
  const flowState = useSyncExternalStore(subscribeFlowState, readFlowState, readFlowState);
  const readestSync = useReadestSyncStore((state) => (bookKey ? state.byBook[bookKey] : undefined));

  return useMemo(() => {
    const readestEnabled = isReadestCloudEnabled(settings);
    // Only backends that can actually run. A web Google Drive whose token
    // expired is still `enabled` but silently skipped, so counting it would
    // both inflate the provider list and lend its stale lastSyncedAt to
    // "Synced X ago".
    const backends = getReadyFileSyncBackends(settings);

    const providers: CloudSyncProviderStatus[] = [
      ...(readestEnabled
        ? [
            {
              kind: 'readest' as const,
              name: cloudProviderDisplayName('readest'),
              lastSyncedAt: Math.max(nativeLastSyncedAt, readestSync?.lastSyncedAt ?? 0),
              syncing: !!readestSync?.pending,
              failed: !!readestSync?.lastError,
            },
          ]
        : []),
      ...backends.map((kind) => ({
        kind,
        name: cloudProviderDisplayName(kind),
        lastSyncedAt: settings[settingsKeyForBackend(kind)]?.lastSyncedAt ?? 0,
        syncing: !!fileSyncByKind[kind]?.isSyncing,
        failed: !!fileSyncLastError[kind],
      })),
      ...(bookKey && settings.hardcover?.enabled && isHardcoverConnected(settings.hardcover)
        ? [
            {
              kind: 'hardcover' as const,
              name: 'Hardcover',
              lastSyncedAt: settings.hardcover.lastSyncedAt ?? 0,
              syncing: !!hardcoverSync?.pending,
              failed: !!hardcoverSync?.lastError,
            },
          ]
        : []),
      ...(bookKey && settings.bookorbit && isBookOrbitPassEnabled(settings.bookorbit)
        ? [
            {
              kind: 'bookorbit' as const,
              name: 'BookOrbit',
              lastSyncedAt: getLastReadingSyncAt(flowState, 'bookorbit'),
              syncing: !!bookOrbitSync?.pending,
              failed: !!bookOrbitSync?.lastError,
            },
          ]
        : []),
      ...(bookKey && settings.grimmory && isGrimmoryReadingSyncEnabled(settings.grimmory)
        ? [
            {
              kind: 'grimmory' as const,
              name: 'Grimmory',
              lastSyncedAt: getLastReadingSyncAt(flowState, 'grimmory'),
              syncing: !!grimmorySync?.pending,
              failed: !!grimmorySync?.lastError,
            },
          ]
        : []),
    ];

    const syncing = providers.some((p) => p.syncing);
    const failed = providers.some((p) => p.failed);
    const lastSyncedAt = Math.max(0, ...providers.map((p) => p.lastSyncedAt));
    const needsSignIn =
      !user && providers.length > 0 && providers.every((p) => p.kind === 'readest');

    const label = needsSignIn
      ? _('Sign in to Sync')
      : syncing
        ? _('Syncing…')
        : failed
          ? _('Sync failed')
          : lastSyncedAt
            ? _('Synced {{time}}', { time: formatSyncTimeFromNow(lastSyncedAt) })
            : _('Never synced');

    return { providers, syncing, failed, lastSyncedAt, needsSignIn, label };
  }, [
    _,
    user,
    settings,
    fileSyncByKind,
    fileSyncLastError,
    nativeLastSyncedAt,
    bookKey,
    hardcoverSync,
    bookOrbitSync,
    grimmorySync,
    flowState,
    readestSync,
  ]);
};

export default useCloudSyncStatus;
