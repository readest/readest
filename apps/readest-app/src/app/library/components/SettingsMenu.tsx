import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import { PiUserCircle, PiUserCircleCheck, PiGear, PiChartBar, PiCardsThree } from 'react-icons/pi';
import { PiSun, PiMoon } from 'react-icons/pi';
import { TbMusicDown, TbSunMoon } from 'react-icons/tb';
import { MdCloudSync, MdSync, MdSyncProblem, MdOutlineSensors } from 'react-icons/md';

import { useAppRouter } from '@/hooks/useAppRouter';
import { isTauriAppPlatform, isWebAppPlatform } from '@/services/environment';
import { DOWNLOAD_READEST_URL } from '@/services/constants';
import { setReadingStatsDialogVisible } from '@/components/stats/ReadingStatsDialog';
import { setVocabularyDialogVisible } from '@/components/vocabulary/VocabularyDialog';
import { setBackupDialogVisible } from '@/app/library/components/BackupWindow';
import { setCacheManagerDialogVisible } from '@/app/library/components/CacheManagerWindow';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useQuotaStats } from '@/hooks/useQuotaStats';
import { useAICredits } from '@/hooks/useAICredits';
import { useUserActions } from '@/hooks/useUserActions';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useCloudSyncStatus } from '@/hooks/useCloudSyncStatus';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useTransferQueue } from '@/hooks/useTransferQueue';
import { useTTSDownloadStore } from '@/store/ttsDownloadStore';
import { useShallow } from 'zustand/react/shallow';
import { navigateToLogin, navigateToProfile } from '@/utils/nav';
import { canToggleFullScreen, tauriHandleSetAlwaysOnTop, toggleFullScreen } from '@/utils/window';
import { setAboutDialogVisible } from '@/components/AboutWindow';
import { setMigrateDataDirDialogVisible } from '@/app/library/components/MigrateDataWindow';
import { requestStoragePermission } from '@/utils/permission';
import { saveSysSettings } from '@/helpers/settings';
import {
  getBiometricStatus,
  getBiometryLabelKey,
  isBiometricSupported,
} from '@/services/biometric';
import { selectDirectory } from '@/utils/bridge';
import { nextThemeMode } from '@/utils/ambientLight';
import UserAvatar from '@/components/UserAvatar';
import MenuItem from '@/components/MenuItem';
import Quota from '@/components/Quota';
import Menu from '@/components/Menu';
import { type AppLockDialogMode, useAppLockStore } from '@/store/appLockStore';

interface SettingsMenuProps {
  onPullLibrary: (fullRefresh?: boolean, verbose?: boolean) => void;
  setIsDropdownOpen?: (isOpen: boolean) => void;
}

const SettingsMenu: React.FC<SettingsMenuProps> = ({ onPullLibrary, setIsDropdownOpen }) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { envConfig, appService } = useEnv();
  const { user } = useAuth();
  const { userProfilePlan, quotas: planQuotas } = useQuotaStats(true);
  const aiCredits = useAICredits();
  const quotas = aiCredits ? [...planQuotas, aiCredits] : planQuotas;
  const { handleLogout } = useUserActions();
  const { themeMode, setThemeMode } = useThemeStore();
  const { settings, setSettingsDialogOpen } = useSettingsStore();
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState(settings.alwaysOnTop);
  const [isOpenLastBooks, setIsOpenLastBooks] = useState(settings.openLastBooks);
  const [isAutoImportBooksOnOpen, setIsAutoImportBooksOnOpen] = useState(
    settings.autoImportBooksOnOpen,
  );
  const [savedBookCoverForLockScreen, setSavedBookCoverForLockScreen] = useState(
    settings.savedBookCoverForLockScreen || '',
  );
  const iconSize = useResponsiveSize(16);

  const [isRefreshingMetadata, setIsRefreshingMetadata] = useState(false);
  const [refreshMetadataProgress, setRefreshMetadataProgress] = useState('');
  const { openDialog: openAppLockDialogInStore } = useAppLockStore();
  const isPinEnabled = !!settings.pinCodeEnabled;
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometryLabelKey, setBiometryLabelKey] = useState('');
  const showBiometricToggle = !!appService?.isMobileApp && isPinEnabled && biometricAvailable;

  useEffect(() => {
    if (!isBiometricSupported(appService) || !isPinEnabled) return;
    let cancelled = false;
    void getBiometricStatus().then(({ available, biometryType }) => {
      if (cancelled) return;
      setBiometricAvailable(available);
      setBiometryLabelKey(getBiometryLabelKey(biometryType));
    });
    return () => {
      cancelled = true;
    };
  }, [appService, isPinEnabled]);

  const toggleBiometricUnlock = () => {
    void saveSysSettings(envConfig, 'biometricUnlockEnabled', !settings.biometricUnlockEnabled);
  };

  const openAppLockDialog = (mode: AppLockDialogMode) => {
    openAppLockDialogInStore(mode);
    setIsDropdownOpen?.(false);
  };
  const { isSyncing, setLibrary } = useLibraryStore();
  const { stats, hasActiveTransfers, setIsTransferQueueOpen } = useTransferQueue();

  const openTransferQueue = () => {
    setIsTransferQueueOpen(true);
    setIsDropdownOpen?.(false);
  };

  const audioQueue = useTTSDownloadStore(
    useShallow(({ items }) => {
      const rows = Object.values(items);
      const count = (status: string) => rows.filter((row) => row.status === status).length;
      return { active: count('in_progress'), pending: count('pending'), failed: count('failed') };
    }),
  );
  const openAudioDownloads = () => {
    useTTSDownloadStore.getState().setManagerOpen(true);
    setIsDropdownOpen?.(false);
  };

  const showAboutReadest = () => {
    setAboutDialogVisible(true);
    setIsDropdownOpen?.(false);
  };

  const downloadReadest = () => {
    window.open(DOWNLOAD_READEST_URL, '_blank');
    setIsDropdownOpen?.(false);
  };

  const handleUserLogin = () => {
    navigateToLogin(router);
    setIsDropdownOpen?.(false);
  };

  const handleUserProfile = () => {
    navigateToProfile(router);
    setIsDropdownOpen?.(false);
  };

  const handleSyncSettings = () => {
    navigateToProfile(router, 'sync');
    setIsDropdownOpen?.(false);
  };

  const onLogout = () => {
    setIsDropdownOpen?.(false);
    void handleLogout();
  };

  const cycleThemeMode = () => {
    setThemeMode(nextThemeMode(themeMode, !!appService?.hasAmbientLightSensor));
  };

  const handleFullScreen = () => {
    toggleFullScreen(appService);
    setIsDropdownOpen?.(false);
  };

  const toggleOpenInNewWindow = () => {
    saveSysSettings(envConfig, 'openBookInNewWindow', !settings.openBookInNewWindow);
    setIsDropdownOpen?.(false);
  };

  const toggleAlwaysOnTop = () => {
    const newValue = !settings.alwaysOnTop;
    saveSysSettings(envConfig, 'alwaysOnTop', newValue);
    setIsAlwaysOnTop(newValue);
    tauriHandleSetAlwaysOnTop(newValue);
    setIsDropdownOpen?.(false);
  };

  const toggleAutoImportBooksOnOpen = () => {
    const newValue = !settings.autoImportBooksOnOpen;
    saveSysSettings(envConfig, 'autoImportBooksOnOpen', newValue);
    setIsAutoImportBooksOnOpen(newValue);
  };

  const toggleOpenLastBooks = () => {
    const newValue = !settings.openLastBooks;
    saveSysSettings(envConfig, 'openLastBooks', newValue);
    setIsOpenLastBooks(newValue);
  };

  const handleUpgrade = () => {
    navigateToProfile(router);
    setIsDropdownOpen?.(false);
  };

  const handleSetRootDir = () => {
    setMigrateDataDirDialogVisible(true);
    setIsDropdownOpen?.(false);
  };

  const handleBackupRestore = () => {
    setIsDropdownOpen?.(false);
    setBackupDialogVisible(true);
  };

  const handleManageCache = () => {
    setIsDropdownOpen?.(false);
    setCacheManagerDialogVisible(true);
  };

  const handleRefreshMetadata = async () => {
    if (!appService || isRefreshingMetadata) return;
    setIsRefreshingMetadata(true);
    setRefreshMetadataProgress(_('Loading library...'));
    try {
      const books = await appService.loadLibraryBooks();
      const activeBooks = books.filter((b) => !b.deletedAt);
      let refreshed = 0;
      for (let i = 0; i < activeBooks.length; i++) {
        setRefreshMetadataProgress(`${i + 1} / ${activeBooks.length}`);
        try {
          if (await appService.refreshBookMetadata(activeBooks[i]!)) {
            refreshed++;
          }
        } catch {
          // Skip books whose files can't be opened
        }
      }
      setLibrary(books);
      await appService.saveLibraryBooks(books);
      setRefreshMetadataProgress(_('{{count}} books refreshed', { count: refreshed }));
      onPullLibrary(true);
      setTimeout(() => {
        setIsRefreshingMetadata(false);
        setRefreshMetadataProgress('');
      }, 2000);
    } catch (error) {
      console.error('Failed to refresh metadata:', error);
      setRefreshMetadataProgress(_('Failed to refresh metadata'));
      setTimeout(() => {
        setIsRefreshingMetadata(false);
        setRefreshMetadataProgress('');
      }, 2000);
    }
  };

  const openReadingStats = () => {
    setIsDropdownOpen?.(false);
    setReadingStatsDialogVisible(true);
  };

  const openVocabulary = () => {
    setIsDropdownOpen?.(false);
    setVocabularyDialogVisible(true);
  };

  const openSettingsDialog = () => {
    setIsDropdownOpen?.(false);
    setSettingsDialogOpen(true);
  };

  const handleSetSavedBookCoverForLockScreen = async () => {
    const isAndroidApp = appService?.isAndroidApp;
    if (isAndroidApp && !(await requestStoragePermission())) return;

    const newValue = settings.savedBookCoverForLockScreen ? '' : 'default';
    if (isAndroidApp && newValue) {
      const response = await selectDirectory();
      if (response.path) {
        saveSysSettings(envConfig, 'savedBookCoverForLockScreenPath', response.path);
      }
    }
    saveSysSettings(envConfig, 'savedBookCoverForLockScreen', newValue);
    setSavedBookCoverForLockScreen(newValue);
  };

  const handleSyncLibrary = () => {
    onPullLibrary(true, true);
    setIsDropdownOpen?.(false);
  };

  const avatarUrl = user?.user_metadata?.['picture'] || user?.user_metadata?.['avatar_url'];
  const userFullName = user?.user_metadata?.['full_name'];
  const userDisplayName = userFullName ? userFullName.split(' ')[0] : null;
  const themeModeLabel =
    themeMode === 'dark'
      ? _('Dark Mode')
      : themeMode === 'light'
        ? _('Light Mode')
        : themeMode === 'ambient'
          ? _('Ambient Mode')
          : _('Auto Mode');

  const savedBookCoverPath = settings.savedBookCoverForLockScreenPath;
  const coverDir = savedBookCoverPath ? savedBookCoverPath.split('/').pop() : 'Images';
  const savedBookCoverDescription = `💾 ${coverDir}/last-book-cover.png`;

  // The sync row reports the health of whatever the user selected. Native
  // cursors freeze while Readest Cloud is off (the book/progress/note channels
  // are gated), so the file engine's timestamps have to stand in.
  // Shared with the reader's View menu (#5910) so both surfaces answer "is my
  // sync healthy?" identically. The hook gates the native cursors on whether
  // Readest Cloud is actually enabled and drops backends that cannot run right
  // now (a web Google Drive whose token expired is still `enabled` but silently
  // skipped, so counting it would inflate the count and lend its stale
  // lastSyncedAt to "Synced X ago").
  const syncStatus = useCloudSyncStatus(
    Math.max(
      settings.lastSyncedAtBooks || 0,
      settings.lastSyncedAtConfigs || 0,
      settings.lastSyncedAtNotes || 0,
    ),
  );
  const fileBackendCount = syncStatus.providers.filter((p) => p.kind !== 'readest').length;
  // Hoisted out of the `_()` call below: i18next-scanner parses the options
  // object with esprima, which chokes on TypeScript's `!` non-null assertion.
  const firstProviderName = syncStatus.providers[0]?.name ?? '';

  return (
    <Menu
      className={clsx(
        'settings-menu dropdown-content no-triangle',
        'z-20 mt-2 max-w-[90vw] shadow-2xl',
      )}
      onCancel={() => setIsDropdownOpen?.(false)}
    >
      {user ? (
        <MenuItem
          label={
            userDisplayName
              ? _('Logged in as {{userDisplayName}}', { userDisplayName })
              : _('Logged in')
          }
          labelClass='max-w-40! truncate text-nowrap!'
          aria-label={_('View account details and quota')}
          Icon={
            avatarUrl ? (
              <UserAvatar url={avatarUrl} size={iconSize} DefaultIcon={PiUserCircleCheck} />
            ) : (
              PiUserCircleCheck
            )
          }
        >
          <ul className='ms-0 flex flex-col ps-0 before:hidden'>
            <MenuItem
              label={syncStatus.label}
              Icon={syncStatus.needsSignIn || syncStatus.failed ? MdSyncProblem : MdSync}
              labelClass='ps-2 pe-1 mx-0!'
              iconClassName={
                (user && isSyncing) || syncStatus.syncing ? 'animate-reverse-spin' : ''
              }
              onClick={handleSyncLibrary}
              description={
                fileBackendCount === 0
                  ? undefined
                  : syncStatus.providers.length > 1
                    ? // Several providers named in full would overrun the row; show a
                      // count. `count` (not a plain var) so i18next applies each
                      // locale's plural rule — the common case is exactly 2, where
                      // Slavic/Arabic paucal forms differ from the generic plural.
                      _('Library sync via {{count}} providers', {
                        count: syncStatus.providers.length,
                      })
                    : _('Library sync via {{provider}}', {
                        provider: firstProviderName,
                      })
              }
            />
            {quotas.length > 0 && (
              <button
                onClick={handleUserProfile}
                className='hover:bg-base-300 w-full rounded-md'
                style={{
                  paddingInlineStart: `${iconSize}px`,
                }}
              >
                <Quota quotas={quotas} labelClassName='h-10 ps-3 pe-2' />
              </button>
            )}
            <MenuItem label={_('Account')} onClick={handleUserProfile} />
            <MenuItem label={_('Sign Out')} onClick={onLogout} />
            <MenuItem label={_('Sync Settings')} onClick={handleSyncSettings} />
          </ul>
        </MenuItem>
      ) : (
        <MenuItem label={_('Sign In')} Icon={PiUserCircle} onClick={handleUserLogin}></MenuItem>
      )}

      <MenuItem
        label={_('Cloud File Transfers')}
        Icon={MdCloudSync}
        description={
          hasActiveTransfers
            ? _('{{activeCount}} active, {{pendingCount}} pending', {
                activeCount: stats.active,
                pendingCount: stats.pending,
              })
            : stats.failed > 0
              ? _('{{failedCount}} failed', { failedCount: stats.failed })
              : ''
        }
        onClick={openTransferQueue}
      />
      {audioQueue.active + audioQueue.pending + audioQueue.failed > 0 && (
        <MenuItem
          label={_('Audio Downloads')}
          Icon={TbMusicDown}
          description={
            audioQueue.active + audioQueue.pending > 0
              ? _('{{activeCount}} active, {{pendingCount}} pending', {
                  activeCount: audioQueue.active,
                  pendingCount: audioQueue.pending,
                })
              : _('{{failedCount}} failed', { failedCount: audioQueue.failed })
          }
          onClick={openAudioDownloads}
        />
      )}
      {isTauriAppPlatform() && (
        <MenuItem
          label={_('Auto Import on File Open')}
          toggled={isAutoImportBooksOnOpen}
          onClick={toggleAutoImportBooksOnOpen}
        />
      )}
      {isTauriAppPlatform() && (
        <MenuItem
          label={_('Open Last Book on Start')}
          toggled={isOpenLastBooks}
          onClick={toggleOpenLastBooks}
        />
      )}
      <hr aria-hidden='true' className='border-base-200 my-1' />
      {appService?.hasWindow && (
        <MenuItem
          label={_('Open Book in New Window')}
          toggled={settings.openBookInNewWindow}
          onClick={toggleOpenInNewWindow}
        />
      )}
      {canToggleFullScreen(appService) && (
        <MenuItem label={_('Fullscreen')} onClick={handleFullScreen} />
      )}
      {appService?.hasWindow && (
        <MenuItem label={_('Always on Top')} toggled={isAlwaysOnTop} onClick={toggleAlwaysOnTop} />
      )}
      <MenuItem
        label={themeModeLabel}
        Icon={
          themeMode === 'dark'
            ? PiMoon
            : themeMode === 'light'
              ? PiSun
              : themeMode === 'ambient'
                ? MdOutlineSensors
                : TbSunMoon
        }
        onClick={cycleThemeMode}
      />
      <MenuItem label={_('Reading Statistics')} Icon={PiChartBar} onClick={openReadingStats} />
      <MenuItem label={_('Vocabulary')} Icon={PiCardsThree} onClick={openVocabulary} />
      <MenuItem label={_('Settings')} Icon={PiGear} onClick={openSettingsDialog} />
      <hr aria-hidden='true' className='border-base-200 my-1' />
      <MenuItem label={_('Advanced Settings')}>
        <ul className='ms-0 flex flex-col ps-0 before:hidden'>
          <MenuItem label={_('Backup & Restore')} onClick={handleBackupRestore} />
          {appService?.canCustomizeRootDir && (
            <MenuItem label={_('Change Data Location')} onClick={handleSetRootDir} />
          )}
          <MenuItem
            label={_('Refresh Metadata')}
            description={refreshMetadataProgress}
            onClick={handleRefreshMetadata}
            disabled={isRefreshingMetadata}
          />
          {(appService?.isMobileApp || appService?.isDesktopApp) && (
            <MenuItem label={_('Manage Cache')} onClick={handleManageCache} />
          )}
          {!isPinEnabled && (
            <MenuItem
              label={_('Set PIN…')}
              tooltip={
                appService?.isMobileApp
                  ? _('Require a PIN (and biometrics, if available) to open Readest')
                  : _('Require a 4-digit PIN to open Readest')
              }
              onClick={() => openAppLockDialog('set')}
            />
          )}
          {isPinEnabled && (
            <MenuItem label={_('Change PIN…')} onClick={() => openAppLockDialog('change')} />
          )}
          {isPinEnabled && (
            <MenuItem label={_('Disable PIN…')} onClick={() => openAppLockDialog('disable')} />
          )}
          {showBiometricToggle && (
            <MenuItem
              label={_('Unlock with {{biometry}}', { biometry: _(biometryLabelKey) })}
              toggled={!!settings.biometricUnlockEnabled}
              onClick={toggleBiometricUnlock}
            />
          )}
          {(appService?.isAndroidApp || appService?.hasSleepCover) && (
            <MenuItem
              label={_('Save Book Cover')}
              tooltip={_('Auto-save last book cover')}
              description={
                appService.hasSleepCover
                  ? _('Shown while the device sleeps')
                  : savedBookCoverForLockScreen
                    ? savedBookCoverDescription
                    : ''
              }
              toggled={!!savedBookCoverForLockScreen}
              onClick={handleSetSavedBookCoverForLockScreen}
            />
          )}
        </ul>
      </MenuItem>
      <hr aria-hidden='true' className='border-base-200 my-1' />
      {user && userProfilePlan === 'free' && (
        <MenuItem label={_('Upgrade to Readest Premium')} onClick={handleUpgrade} />
      )}
      {isWebAppPlatform() && <MenuItem label={_('Download Readest')} onClick={downloadReadest} />}
      <MenuItem label={_('About Readest')} onClick={showAboutReadest} />
    </Menu>
  );
};

export default SettingsMenu;
