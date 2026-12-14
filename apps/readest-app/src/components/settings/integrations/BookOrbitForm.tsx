import clsx from 'clsx';
import React, { useRef, useState, useEffect, useMemo } from 'react';
import { md5 } from 'js-md5';
import { type as osType } from '@tauri-apps/plugin-os';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { BookOrbitClient } from '@/services/bookorbit/BookOrbitClient';
import { BookOrbitAuthError } from '@/services/bookorbit/client';
import { createBookOrbitClient } from '@/services/bookorbit/createClient';
import type { BookOrbitLibrary } from '@/services/bookorbit/client';
import {
  cancelBookOrbitLibrarySync,
  removeBookOrbitLibraryBooks,
  syncBookOrbitLibrary,
} from '@/services/bookorbit/librarySync';
import { KOSyncStrategy } from '@/types/settings';
import { debounce } from '@/utils/debounce';
import { getOSPlatform } from '@/utils/misc';
import {
  formatCustomHeadersInput,
  hasCustomHeaders,
  parseCustomHeadersInput,
} from '@/utils/customHeaders';
import SubPageHeader from '../SubPageHeader';
import {
  BoxedList,
  SectionTitle,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
  Tips,
} from '../primitives';
import { allowsSelfSignedCert } from '@/utils/tls';
import SelfSignedCertSwitch from './SelfSignedCertSwitch';

interface BookOrbitFormProps {
  onBack: () => void;
}

type BookOrbitToggleField = 'syncProgress' | 'syncNotes' | 'syncStats' | 'syncBookStates';
type BoolListener = (value: boolean) => void;

let settingsWriteQueue: Promise<unknown> = Promise.resolve();
let disconnectInFlight = false;
const disconnectListeners = new Set<BoolListener>();
let toggleSyncLibraryInFlight = false;
const toggleSyncLibraryListeners = new Set<BoolListener>();
let pendingLibraryRemovalRetry = false;
const pendingLibraryRemovalRetryListeners = new Set<BoolListener>();

const enqueueSettingsWrite = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = settingsWriteQueue.then(fn, fn);
  settingsWriteQueue = run.catch(() => {});
  return run;
};

const setDisconnectInFlight = (value: boolean) => {
  disconnectInFlight = value;
  for (const listener of disconnectListeners) {
    listener(value);
  }
};

const subscribeDisconnectInFlight = (listener: BoolListener) => {
  disconnectListeners.add(listener);
  return () => {
    disconnectListeners.delete(listener);
  };
};

const setToggleSyncLibraryInFlight = (value: boolean) => {
  toggleSyncLibraryInFlight = value;
  for (const listener of toggleSyncLibraryListeners) {
    listener(value);
  }
};

const subscribeToggleSyncLibraryInFlight = (listener: BoolListener) => {
  toggleSyncLibraryListeners.add(listener);
  return () => {
    toggleSyncLibraryListeners.delete(listener);
  };
};

const setPendingLibraryRemovalRetry = (value: boolean) => {
  pendingLibraryRemovalRetry = value;
  for (const listener of pendingLibraryRemovalRetryListeners) {
    listener(value);
  }
};

const subscribePendingLibraryRemovalRetry = (listener: BoolListener) => {
  pendingLibraryRemovalRetryListeners.add(listener);
  return () => {
    pendingLibraryRemovalRetryListeners.delete(listener);
  };
};

export const resetBookOrbitFormStateForTests = () => {
  settingsWriteQueue = Promise.resolve();
  disconnectInFlight = false;
  disconnectListeners.clear();
  toggleSyncLibraryInFlight = false;
  toggleSyncLibraryListeners.clear();
  pendingLibraryRemovalRetry = false;
  pendingLibraryRemovalRetryListeners.clear();
};

const BookOrbitForm: React.FC<BookOrbitFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const tRef = useRef(_);
  tRef.current = _;
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { envConfig, appService } = useEnv();

  const [url, setUrl] = useState(settings.bookorbit.serverUrl || '');
  const [username, setUsername] = useState(settings.bookorbit.username || '');
  const [password, setPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);
  const [deviceName, setDeviceName] = useState('');
  const [osName, setOsName] = useState('');
  const [customHeadersInput, setCustomHeadersInput] = useState(
    formatCustomHeadersInput(settings.bookorbit.customHeaders),
  );
  const [headerError, setHeaderError] = useState('');
  // A connection accepts self-signed certificates unless the user turns it off.
  const [allowSelfSignedCert, setAllowSelfSignedCert] = useState(
    allowsSelfSignedCert(settings.bookorbit),
  );
  const [libraries, setLibraries] = useState<BookOrbitLibrary[]>([]);
  const [isLoadingLibraries, setIsLoadingLibraries] = useState(false);
  const [librariesError, setLibrariesError] = useState('');
  const [librariesReloadNonce, setLibrariesReloadNonce] = useState(0);
  const [isSyncingLibrary, setIsSyncingLibrary] = useState(false);
  const syncRunEpochRef = useRef(0);
  const [isDisconnecting, setIsDisconnecting] = useState(() => disconnectInFlight);
  const [isTogglingSyncLibrary, setIsTogglingSyncLibrary] = useState(
    () => toggleSyncLibraryInFlight,
  );
  const [pendingRemovalRetry, setPendingRemovalRetry] = useState(() => pendingLibraryRemovalRetry);

  useEffect(() => {
    setIsDisconnecting(disconnectInFlight);
    setIsTogglingSyncLibrary(toggleSyncLibraryInFlight);
    setPendingRemovalRetry(pendingLibraryRemovalRetry);
    const unsubDisconnect = subscribeDisconnectInFlight(setIsDisconnecting);
    const unsubToggle = subscribeToggleSyncLibraryInFlight(setIsTogglingSyncLibrary);
    const unsubRemovalRetry = subscribePendingLibraryRemovalRetry(setPendingRemovalRetry);
    return () => {
      unsubDisconnect();
      unsubToggle();
      unsubRemovalRetry();
    };
  }, []);

  useEffect(() => {
    const formatOsName = (name: string): string => {
      if (!name) return '';
      if (name.toLowerCase() === 'macos') return 'macOS';
      if (name.toLowerCase() === 'ios') return 'iOS';
      return name.charAt(0).toUpperCase() + name.slice(1);
    };

    const getOsName = async () => {
      let name = '';
      if (appService?.appPlatform === 'tauri') {
        name = await osType();
      } else {
        const platform = getOSPlatform();
        if (platform !== 'unknown') {
          name = platform;
        }
      }
      setOsName(formatOsName(name));
    };
    getOsName();
  }, [appService]);

  useEffect(() => {
    const defaultName = osName ? `Readest (${osName})` : 'Readest';
    setDeviceName(settings.bookorbit.deviceName || defaultName);
  }, [settings.bookorbit.deviceName, osName]);

  const isConfigured = useMemo(() => !!settings.bookorbit.userkey, [settings.bookorbit.userkey]);
  const hasRestCredentials = Boolean(
    (settings.bookorbit.username && settings.bookorbit.password) || settings.bookorbit.apiKey,
  );

  const loadLibrariesErrorMsg = _('Failed to load libraries from the server.');
  useEffect(() => {
    if (!isConfigured || !settings.bookorbit.syncLibrary || !hasRestCredentials) {
      setLibraries([]);
      setLibrariesError('');
      setIsLoadingLibraries(false);
      return;
    }
    let cancelled = false;
    const loadLibraries = async () => {
      const client = createBookOrbitClient();
      if (!client) {
        setIsLoadingLibraries(false);
        return;
      }
      setIsLoadingLibraries(true);
      setLibrariesError('');
      try {
        const fetched = await client.getLibraries();
        if (!cancelled) setLibraries(fetched);
      } catch {
        if (!cancelled) {
          setLibrariesError(loadLibrariesErrorMsg);
        }
      } finally {
        if (!cancelled) setIsLoadingLibraries(false);
      }
    };
    void loadLibraries();
    return () => {
      cancelled = true;
    };
  }, [
    isConfigured,
    settings.bookorbit.syncLibrary,
    settings.bookorbit.serverUrl,
    settings.bookorbit.username,
    settings.bookorbit.password,
    settings.bookorbit.apiKey,
    settings.bookorbit.allowSelfSignedCert,
    settings.bookorbit.customHeaders,
    hasRestCredentials,
    librariesReloadNonce,
    loadLibrariesErrorMsg,
  ]);

  const debouncedSaveDeviceName = useMemo(
    () =>
      debounce((newDeviceName: string) => {
        if (disconnectInFlight) return;
        void enqueueSettingsWrite(async () => {
          if (disconnectInFlight) return;
          const latest = useSettingsStore.getState().settings;
          if (!latest.bookorbit.userkey) return;
          const newSettings = {
            ...latest,
            bookorbit: { ...latest.bookorbit, deviceName: newDeviceName },
          };
          setSettings(newSettings);
          await saveSettings(envConfig, newSettings);
        });
      }, 500),
    [setSettings, saveSettings, envConfig],
  );

  const handleDeviceNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (disconnectInFlight) return;
    const newName = e.target.value;
    setDeviceName(newName);
    debouncedSaveDeviceName(newName);
  };

  const debouncedSaveCustomHeaders = useMemo(
    () =>
      debounce((input: string) => {
        if (disconnectInFlight) return;
        const parsed = parseCustomHeadersInput(input, tRef.current);
        if (parsed.error) {
          setHeaderError(parsed.error);
          return;
        }
        setHeaderError('');
        void enqueueSettingsWrite(async () => {
          if (disconnectInFlight) return;
          const latest = useSettingsStore.getState().settings;
          if (!latest.bookorbit.userkey) return;
          const bookorbit = {
            ...latest.bookorbit,
            customHeaders: hasCustomHeaders(parsed.headers) ? parsed.headers : undefined,
          };
          const newSettings = { ...latest, bookorbit };
          setSettings(newSettings);
          await saveSettings(envConfig, newSettings);
        });
      }, 500),
    [setSettings, saveSettings, envConfig],
  );

  useEffect(() => {
    setUrl(settings.bookorbit.serverUrl || '');
  }, [settings.bookorbit.serverUrl]);

  useEffect(() => {
    setUsername(settings.bookorbit.username || '');
  }, [settings.bookorbit.username]);

  useEffect(() => {
    setAllowSelfSignedCert(allowsSelfSignedCert(settings.bookorbit));
  }, [settings.bookorbit.allowSelfSignedCert]);

  useEffect(() => {
    if (debouncedSaveCustomHeaders.pending()) return;
    setCustomHeadersInput((prev) => {
      const parsedPrev = parseCustomHeadersInput(prev, tRef.current);
      const prevNorm = parsedPrev.error ? null : JSON.stringify(parsedPrev.headers ?? {});
      const nextNorm = JSON.stringify(settings.bookorbit.customHeaders ?? {});
      if (prevNorm === nextNorm) return prev;
      return formatCustomHeadersInput(settings.bookorbit.customHeaders);
    });
  }, [settings.bookorbit.customHeaders, debouncedSaveCustomHeaders]);

  useEffect(() => {
    return () => {
      debouncedSaveDeviceName.flush();
      debouncedSaveCustomHeaders.flush();
    };
  }, [debouncedSaveDeviceName, debouncedSaveCustomHeaders]);

  const handleCustomHeadersChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (disconnectInFlight) return;
    const newInput = e.target.value;
    setCustomHeadersInput(newInput);
    debouncedSaveCustomHeaders(newInput);
  };

  const handleConnect = async () => {
    if (disconnectInFlight) return;
    const parsedHeaders = parseCustomHeadersInput(customHeadersInput, _);
    if (parsedHeaders.error) {
      setHeaderError(parsedHeaders.error);
      return;
    }
    setHeaderError('');
    setIsConnecting(true);
    try {
      const key = apiKey.trim();
      const baseBookOrbit = useSettingsStore.getState().settings.bookorbit;
      const connectionFields = {
        serverUrl: url,
        username,
        userkey: md5(password),
        // With an API key the audiobook API needs no password, so none is kept.
        password: key ? '' : password,
        apiKey: key,
        deviceName,
        customHeaders: hasCustomHeaders(parsedHeaders.headers) ? parsedHeaders.headers : undefined,
        allowSelfSignedCert,
        enabled: true,
      };
      const client = new BookOrbitClient({ ...baseBookOrbit, ...connectionFields });
      const result = await client.connect();

      if (result.success) {
        setPendingLibraryRemovalRetry(false);
        await enqueueSettingsWrite(async () => {
          if (disconnectInFlight) return;
          const latest = useSettingsStore.getState().settings;
          const newSettings = {
            ...latest,
            bookorbit: { ...latest.bookorbit, ...connectionFields },
          };
          setSettings(newSettings);
          await saveSettings(envConfig, newSettings);
        });
        if (result.message) {
          const infoMessage =
            result.message === 'Connected, but the server does not expose the BookOrbit plugin API.'
              ? _('Connected, but the server does not expose the BookOrbit plugin API.')
              : _('Connected');
          eventDispatcher.dispatch('toast', { message: infoMessage, type: 'info' });
        }
      } else {
        const failMessage =
          result.message === 'Invalid credentials.'
            ? _('Invalid credentials.')
            : result.message === 'Not a BookOrbit server. Check the Server URL.'
              ? _('Not a BookOrbit server. Check the Server URL.')
              : result.message?.startsWith('Authorization failed with status: ')
                ? `${_('Authorization failed')}: ${result.message.slice('Authorization failed with status: '.length)}`
                : _('Connection error');
        eventDispatcher.dispatch('toast', {
          message: `${_('Failed to connect')}: ${failMessage}`,
          type: 'error',
        });
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error && error.message === 'BookOrbit serverUrl is required'
          ? _('BookOrbit serverUrl is required')
          : error instanceof Error && error.message === 'BookOrbit serverUrl must use http or https'
            ? _('BookOrbit serverUrl must use http or https')
            : _('Connection error');
      eventDispatcher.dispatch('toast', {
        message: `${_('Failed to connect')}: ${errorMessage}`,
        type: 'error',
      });
    } finally {
      setIsConnecting(false);
      setPassword('');
      setApiKey('');
    }
  };

  const handleDisconnect = async () => {
    if (disconnectInFlight || toggleSyncLibraryInFlight) return;
    setDisconnectInFlight(true);
    try {
      debouncedSaveDeviceName.cancel();
      debouncedSaveCustomHeaders.cancel();
      syncRunEpochRef.current += 1;
      cancelBookOrbitLibrarySync();
      setIsSyncingLibrary(false);
      await enqueueSettingsWrite(async () => {
        const latest = useSettingsStore.getState().settings;
        // Disable sync first while keeping credentials intact so Disconnect stays
        // visible for retry if removing synced library rows fails.
        const disabledSettings = {
          ...latest,
          bookorbit: {
            ...latest.bookorbit,
            enabled: false,
            syncLibrary: false,
          },
        };
        await saveSettings(envConfig, disabledSettings);
        setSettings(disabledSettings);
      });
      if (appService) {
        await removeBookOrbitLibraryBooks(appService, { detachDownloaded: true });
      }
      setPendingLibraryRemovalRetry(false);
      setUsername('');
      setHeaderError('');
      setLibraries([]);
      setLibrariesError('');
      await enqueueSettingsWrite(async () => {
        const postRemoveLatest = useSettingsStore.getState().settings;
        setCustomHeadersInput(formatCustomHeadersInput(postRemoveLatest.bookorbit.customHeaders));
        const clearedSettings = {
          ...postRemoveLatest,
          bookorbit: {
            ...postRemoveLatest.bookorbit,
            username: '',
            userkey: '',
            password: '',
            apiKey: '',
            enabled: false,
            syncLibrary: false,
            libraryIds: undefined,
            lastLibrarySyncAt: undefined,
          },
        };
        await saveSettings(envConfig, clearedSettings);
        setSettings(clearedSettings);
      });
      eventDispatcher.dispatch('toast', { message: _('Disconnected'), type: 'info' });
    } catch {
      eventDispatcher.dispatch('toast', {
        message: _('Failed to save settings'),
        type: 'error',
      });
    } finally {
      setDisconnectInFlight(false);
    }
  };

  const handleRetryLibraryRemoval = async () => {
    if (toggleSyncLibraryInFlight || disconnectInFlight || !pendingLibraryRemovalRetry) return;
    setToggleSyncLibraryInFlight(true);
    try {
      syncRunEpochRef.current += 1;
      cancelBookOrbitLibrarySync();
      setIsSyncingLibrary(false);
      if (appService) {
        await removeBookOrbitLibraryBooks(appService, { detachDownloaded: false });
      }
      setPendingLibraryRemovalRetry(false);
    } catch {
      eventDispatcher.dispatch('toast', {
        message: _('Failed to save settings'),
        type: 'error',
      });
    } finally {
      setToggleSyncLibraryInFlight(false);
    }
  };

  const handleToggleSyncLibrary = async () => {
    if (toggleSyncLibraryInFlight || disconnectInFlight) return;
    if (pendingLibraryRemovalRetry && !useSettingsStore.getState().settings.bookorbit.syncLibrary) {
      await handleRetryLibraryRemoval();
      return;
    }
    setToggleSyncLibraryInFlight(true);
    try {
      let nextEnabled = false;
      let didSave = false;
      await enqueueSettingsWrite(async () => {
        if (disconnectInFlight) return;
        const latest = useSettingsStore.getState().settings;
        if (!latest.bookorbit.userkey) return;
        nextEnabled = !latest.bookorbit.syncLibrary;
        if (!nextEnabled) {
          syncRunEpochRef.current += 1;
          cancelBookOrbitLibrarySync();
          setIsSyncingLibrary(false);
        }
        const bookorbit = { ...latest.bookorbit, syncLibrary: nextEnabled };
        const newSettings = { ...latest, bookorbit };
        await saveSettings(envConfig, newSettings);
        setSettings(newSettings);
        didSave = true;
      });
      if (!didSave) return;
      if (nextEnabled) {
        setPendingLibraryRemovalRetry(false);
        eventDispatcher.dispatch('sync-bookorbit-library');
      } else if (appService) {
        try {
          await removeBookOrbitLibraryBooks(appService, { detachDownloaded: false });
          setPendingLibraryRemovalRetry(false);
        } catch (removeError) {
          // Restore syncLibrary: true (without re-dispatching sync) so the switch
          // stays consistent with remaining shelf cards and cleanup stays retryable.
          let rollbackSucceeded = false;
          await enqueueSettingsWrite(async () => {
            if (disconnectInFlight) return;
            const rollbackLatest = useSettingsStore.getState().settings;
            if (!rollbackLatest.bookorbit.userkey || rollbackLatest.bookorbit.syncLibrary) return;
            const restoredSettings = {
              ...rollbackLatest,
              bookorbit: { ...rollbackLatest.bookorbit, syncLibrary: true },
            };
            try {
              await saveSettings(envConfig, restoredSettings);
              setSettings(restoredSettings);
              rollbackSucceeded = true;
            } catch {
              // Best-effort restore; keep reporting the original removal failure.
            }
          });
          if (!rollbackSucceeded && !disconnectInFlight) {
            const afterRollback = useSettingsStore.getState().settings;
            if (afterRollback.bookorbit.userkey && !afterRollback.bookorbit.syncLibrary) {
              setPendingLibraryRemovalRetry(true);
            }
          }
          throw removeError;
        }
      }
    } catch {
      eventDispatcher.dispatch('toast', {
        message: _('Failed to save settings'),
        type: 'error',
      });
    } finally {
      setToggleSyncLibraryInFlight(false);
    }
  };

  const handleToggleLibraryId = async (libraryId: number) => {
    if (isSyncingLibrary || toggleSyncLibraryInFlight || disconnectInFlight) return;
    syncRunEpochRef.current += 1;
    cancelBookOrbitLibrarySync();
    setIsSyncingLibrary(false);
    try {
      await enqueueSettingsWrite(async () => {
        if (disconnectInFlight) return;
        const latest = useSettingsStore.getState().settings;
        if (!latest.bookorbit.userkey) return;
        const allIds = libraries.map((lib) => lib.id);
        const current = (latest.bookorbit.libraryIds ?? allIds).filter((id) => allIds.includes(id));
        const next = current.includes(libraryId)
          ? current.filter((id) => id !== libraryId)
          : [...current, libraryId];
        const allSelected = allIds.length > 0 && allIds.every((id) => next.includes(id));
        const bookorbit = {
          ...latest.bookorbit,
          libraryIds: allSelected ? undefined : next,
        };
        const newSettings = { ...latest, bookorbit };
        setSettings(newSettings);
        await saveSettings(envConfig, newSettings);
      });
    } catch {
      eventDispatcher.dispatch('toast', {
        message: _('Failed to save settings'),
        type: 'error',
      });
    }
  };

  const handleSyncLibraryNow = async () => {
    if (!appService || isSyncingLibrary || disconnectInFlight) return;
    const runEpoch = ++syncRunEpochRef.current;
    const startLibraryIds = JSON.stringify(
      useSettingsStore.getState().settings.bookorbit.libraryIds ?? null,
    );
    setIsSyncingLibrary(true);
    try {
      const count = await syncBookOrbitLibrary(appService);
      if (syncRunEpochRef.current !== runEpoch) return;
      const latest = useSettingsStore.getState().settings.bookorbit;
      const sameLibrarySelection = JSON.stringify(latest.libraryIds ?? null) === startLibraryIds;
      if (latest.enabled && latest.syncLibrary && latest.userkey && sameLibrarySelection) {
        eventDispatcher.dispatch('toast', {
          message: _('{{count}} book(s) synced', { count }),
          type: 'info',
        });
      }
    } catch (error) {
      if (syncRunEpochRef.current !== runEpoch) return;
      const latest = useSettingsStore.getState().settings.bookorbit;
      if (latest.enabled && latest.syncLibrary && latest.userkey) {
        const httpStatusMatch =
          error instanceof Error ? error.message.match(/^BookOrbit .+ failed: (\d+)$/) : null;
        const reason =
          error instanceof BookOrbitAuthError
            ? _('Invalid credentials.')
            : httpStatusMatch
              ? `${_('Server returned an error')}: ${httpStatusMatch[1]}`
              : error instanceof Error && error.name === 'AbortError'
                ? _('Sync cancelled')
                : _('Connection error');
        eventDispatcher.dispatch('toast', {
          message: `${_('Sync failed')}: ${reason}`,
          type: 'error',
        });
      }
    } finally {
      if (syncRunEpochRef.current === runEpoch) {
        setIsSyncingLibrary(false);
      }
    }
  };

  const handleToggleEnabled = async () => {
    if (disconnectInFlight) return;
    await enqueueSettingsWrite(async () => {
      if (disconnectInFlight) return;
      const latest = useSettingsStore.getState().settings;
      if (!latest.bookorbit.userkey) return;
      const nextEnabled = !latest.bookorbit.enabled;
      if (!nextEnabled) {
        syncRunEpochRef.current += 1;
        cancelBookOrbitLibrarySync();
        setIsSyncingLibrary(false);
      }
      const bookorbit = { ...latest.bookorbit, enabled: nextEnabled };
      const newSettings = { ...latest, bookorbit };
      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    });
  };

  const handleToggleField = (field: BookOrbitToggleField) => async () => {
    if (disconnectInFlight) return;
    await enqueueSettingsWrite(async () => {
      if (disconnectInFlight) return;
      const latest = useSettingsStore.getState().settings;
      if (!latest.bookorbit.userkey) return;
      const bookorbit = { ...latest.bookorbit, [field]: !latest.bookorbit[field] };
      const newSettings = { ...latest, bookorbit };
      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    });
  };

  const handleToggleSelfSignedCert = async () => {
    if (disconnectInFlight) return;
    await enqueueSettingsWrite(async () => {
      if (disconnectInFlight) return;
      const latest = useSettingsStore.getState().settings;
      if (!latest.bookorbit.userkey) return;
      const bookorbit = {
        ...latest.bookorbit,
        allowSelfSignedCert: !allowsSelfSignedCert(latest.bookorbit),
      };
      const newSettings = { ...latest, bookorbit };
      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    });
  };

  const handleToggleAutoSync = async () => {
    if (disconnectInFlight) return;
    await enqueueSettingsWrite(async () => {
      if (disconnectInFlight) return;
      const latest = useSettingsStore.getState().settings;
      if (!latest.bookorbit.userkey) return;
      const bookorbit = { ...latest.bookorbit, autoSync: latest.bookorbit.autoSync === false };
      const newSettings = { ...latest, bookorbit };
      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    });
  };

  const handleStrategyChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (disconnectInFlight) return;
    const strategy = e.target.value as KOSyncStrategy;
    await enqueueSettingsWrite(async () => {
      if (disconnectInFlight) return;
      const latest = useSettingsStore.getState().settings;
      if (!latest.bookorbit.userkey) return;
      const bookorbit = { ...latest.bookorbit, strategy };
      const newSettings = { ...latest, bookorbit };
      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    });
  };

  const description: string = isConfigured
    ? _('Sync as {{userDisplayName}}', { userDisplayName: settings.bookorbit.username })
    : _('Connect to your BookOrbit server.');

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('Integrations')}
        currentLabel={_('BookOrbit')}
        description={description}
        onBack={onBack}
      />

      {isConfigured ? (
        <div className='space-y-5'>
          <BoxedList>
            <SettingsSwitchRow
              label={_('Sync Server Connected')}
              checked={settings.bookorbit.enabled}
              disabled={isDisconnecting}
              onChange={handleToggleEnabled}
            />
            {/* Off = manual sync (#6029): progress is only pushed from the
                book menu's "Push Progress" or the reader's Sync row, so the
                server's reading log isn't filled with debounce-sized
                updates. Pulls stay automatic. */}
            <SettingsSwitchRow
              label={_('Auto Sync')}
              checked={settings.bookorbit.autoSync !== false}
              disabled={isDisconnecting}
              onChange={handleToggleAutoSync}
            />
            <SettingsRow label={_('Sync Strategy')}>
              <SettingsSelect
                value={settings.bookorbit.strategy}
                onChange={handleStrategyChange}
                disabled={isDisconnecting}
                ariaLabel={_('Sync Strategy')}
                options={[
                  { value: 'prompt', label: _('Ask on conflict') },
                  { value: 'silent', label: _('Always use latest') },
                  { value: 'send', label: _('Send only') },
                  { value: 'receive', label: _('Receive only') },
                ]}
              />
            </SettingsRow>
            <SettingsSwitchRow
              label={_('Sync Reading Progress')}
              checked={settings.bookorbit.syncProgress}
              disabled={isDisconnecting}
              onChange={handleToggleField('syncProgress')}
            />
            <SettingsSwitchRow
              label={_('Sync Highlights and Bookmarks')}
              checked={settings.bookorbit.syncNotes}
              disabled={isDisconnecting}
              onChange={handleToggleField('syncNotes')}
            />
            <SettingsSwitchRow
              label={_('Sync Reading Statistics')}
              checked={settings.bookorbit.syncStats}
              disabled={isDisconnecting}
              onChange={handleToggleField('syncStats')}
            />
            <SettingsSwitchRow
              label={_('Sync Reading Status')}
              checked={settings.bookorbit.syncBookStates}
              disabled={isDisconnecting}
              onChange={handleToggleField('syncBookStates')}
            />
            <SettingsSwitchRow
              label={_('Sync Library to Bookshelf')}
              checked={!!settings.bookorbit.syncLibrary}
              disabled={isTogglingSyncLibrary || isDisconnecting}
              onChange={handleToggleSyncLibrary}
            />
            <SettingsRow label={_('Device Name')} className='-me-2'>
              <input
                type='text'
                placeholder={osName ? `Readest (${osName})` : 'Readest'}
                className='input settings-content h-9 max-w-[60%] rounded-md border-0! bg-transparent! pe-3! ps-2! text-end hover:bg-transparent! focus:border-0! focus:bg-transparent! focus:shadow-none! focus:outline-hidden! focus:ring-0!'
                value={deviceName}
                disabled={isDisconnecting}
                onChange={handleDeviceNameChange}
              />
            </SettingsRow>
          </BoxedList>

          {settings.bookorbit.syncLibrary ? (
            <div className='space-y-2'>
              <div className='flex items-center justify-between'>
                <SectionTitle>{_('BookOrbit Libraries')}</SectionTitle>
                <button
                  type='button'
                  onClick={handleSyncLibraryNow}
                  disabled={
                    isSyncingLibrary ||
                    isDisconnecting ||
                    !hasRestCredentials ||
                    !settings.bookorbit.enabled
                  }
                  aria-label={isSyncingLibrary ? _('Syncing...') : _('Sync Now')}
                  aria-busy={isSyncingLibrary}
                  className={clsx(
                    'btn btn-sm btn-ghost eink-bordered',
                    'h-8 min-h-8 rounded-lg px-3 text-xs font-medium',
                  )}
                >
                  {isSyncingLibrary ? (
                    <span className='loading loading-spinner loading-xs' aria-hidden='true' />
                  ) : (
                    _('Sync Now')
                  )}
                </button>
              </div>
              {!hasRestCredentials ? (
                <p className='text-xs text-warning'>
                  {_(
                    'Reconnect with your BookOrbit password or an API key to sync your library into the bookshelf.',
                  )}
                </p>
              ) : isLoadingLibraries ? (
                <div className='flex items-center gap-2 py-2 text-xs text-base-content/60'>
                  <span className='loading loading-spinner loading-xs' aria-hidden='true' />
                  <span>{_('Loading libraries...')}</span>
                </div>
              ) : librariesError ? (
                <div className='flex items-center justify-between gap-2'>
                  <p className='text-xs text-error'>{librariesError}</p>
                  <button
                    type='button'
                    onClick={() => setLibrariesReloadNonce((n) => n + 1)}
                    disabled={isDisconnecting}
                    className='btn btn-sm btn-ghost eink-bordered'
                  >
                    {_('Retry')}
                  </button>
                </div>
              ) : libraries.length > 0 ? (
                <BoxedList>
                  {libraries.map((lib) => {
                    const checked =
                      !settings.bookorbit.libraryIds ||
                      settings.bookorbit.libraryIds.includes(lib.id);
                    return (
                      <SettingsSwitchRow
                        key={lib.id}
                        label={
                          typeof lib.bookCount === 'number'
                            ? `${lib.name} (${lib.bookCount})`
                            : lib.name
                        }
                        checked={checked}
                        disabled={isSyncingLibrary || isTogglingSyncLibrary || isDisconnecting}
                        onChange={() => handleToggleLibraryId(lib.id)}
                      />
                    );
                  })}
                </BoxedList>
              ) : (
                <p className='py-1 text-xs text-base-content/60'>
                  {_('No libraries found on this server.')}
                </p>
              )}
              <p className='text-xs text-base-content/60'>
                {settings.bookorbit.lastLibrarySyncAt
                  ? _('Last synced {{time}}', {
                      time: new Date(settings.bookorbit.lastLibrarySyncAt).toLocaleString(),
                    })
                  : _('Never synced')}
              </p>
            </div>
          ) : (
            pendingRemovalRetry && (
              <div className='flex items-center justify-between gap-2'>
                <p className='text-xs text-error'>{_('Failed to save settings')}</p>
                <button
                  type='button'
                  onClick={handleRetryLibraryRemoval}
                  disabled={isTogglingSyncLibrary || isDisconnecting}
                  className='btn btn-sm btn-ghost eink-bordered'
                >
                  {_('Retry')}
                </button>
              </div>
            )
          )}

          <SelfSignedCertSwitch
            checked={allowsSelfSignedCert(settings.bookorbit)}
            onChange={handleToggleSelfSignedCert}
          />

          <div className='space-y-1.5'>
            <SectionTitle as='label' htmlFor='bookorbit-custom-headers' className='block'>
              {_('Custom Headers (optional)')}
            </SectionTitle>
            <textarea
              id='bookorbit-custom-headers'
              value={customHeadersInput}
              disabled={isDisconnecting}
              onChange={handleCustomHeadersChange}
              placeholder={formatCustomHeadersInput({
                'CF-Access-Client-Id': 'your-client-id',
                'CF-Access-Client-Secret': 'your-client-secret',
              })}
              className='textarea eink-bordered w-full font-mono text-sm placeholder:text-xs'
              rows={4}
              spellCheck={false}
            />
            <span className='text-xs text-base-content/60'>
              {_('Add one header per line using "Header-Name: value".')}
            </span>
            {headerError && (
              <div className='pt-0.5'>
                <span className='text-xs text-error'>{headerError}</span>
              </div>
            )}
          </div>

          <div className='flex justify-end'>
            <button
              type='button'
              onClick={handleDisconnect}
              disabled={isDisconnecting || isTogglingSyncLibrary}
              className={clsx(
                'eink-bordered',
                'h-10 rounded-lg px-4 text-sm font-medium',
                'text-error hover:bg-error/10',
                'transition-colors duration-150',
                'focus-visible:ring-error/40 focus-visible:outline-hidden focus-visible:ring-2',
                'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent eink:disabled:border-dashed',
              )}
            >
              {_('Disconnect')}
            </button>
          </div>
        </div>
      ) : (
        <div className='space-y-5'>
          <form
            className='space-y-4'
            onSubmit={(e) => {
              e.preventDefault();
              handleConnect();
            }}
          >
            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='bookorbit-server-url' className='block'>
                {_('Server URL')}
              </SectionTitle>
              <input
                id='bookorbit-server-url'
                type='text'
                placeholder='https://books.example.com'
                dir='ltr'
                className='input eink-bordered settings-content h-11 w-full focus:outline-hidden rtl:text-right'
                spellCheck='false'
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>

            <SelfSignedCertSwitch
              checked={allowSelfSignedCert}
              onChange={() => setAllowSelfSignedCert(!allowSelfSignedCert)}
            />

            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='bookorbit-username' className='block'>
                {_('Username')}
              </SectionTitle>
              <input
                id='bookorbit-username'
                type='text'
                placeholder={_('Your Username')}
                className='input eink-bordered settings-content h-11 w-full focus:outline-hidden'
                spellCheck='false'
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete='username'
              />
            </div>

            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='bookorbit-password' className='block'>
                {_('Password')}
              </SectionTitle>
              <input
                id='bookorbit-password'
                type='password'
                placeholder={_('Your Password')}
                className='input eink-bordered settings-content h-11 w-full focus:outline-hidden'
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete='current-password'
              />
            </div>

            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='bookorbit-api-key' className='block'>
                {_('API Key (optional)')}
              </SectionTitle>
              <input
                id='bookorbit-api-key'
                type='password'
                placeholder='bok_…'
                className='input eink-bordered settings-content h-11 w-full focus:outline-hidden'
                spellCheck='false'
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                autoComplete='off'
              />
            </div>

            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='bookorbit-custom-headers' className='block'>
                {_('Custom Headers (optional)')}
              </SectionTitle>
              <textarea
                id='bookorbit-custom-headers'
                value={customHeadersInput}
                onChange={(e) => {
                  setCustomHeadersInput(e.target.value);
                  setHeaderError('');
                }}
                placeholder={formatCustomHeadersInput({
                  'CF-Access-Client-Id': 'your-client-id',
                  'CF-Access-Client-Secret': 'your-client-secret',
                })}
                className='textarea eink-bordered w-full font-mono text-sm placeholder:text-xs'
                rows={4}
                spellCheck={false}
              />
              <span className='text-xs text-base-content/60'>
                {_('Add one header per line using "Header-Name: value".')}
              </span>
              {headerError && (
                <div className='pt-0.5'>
                  <span className='text-xs text-error'>{headerError}</span>
                </div>
              )}
            </div>

            <Tips>
              <li>
                {_(
                  'Create KOReader credentials in BookOrbit under Settings > Integrations > KOReader, then enter them here with your server address.',
                )}
              </li>
              <li>
                {_(
                  'On BookOrbit 3.8.0 or later, an API key from Settings > Account > API keys streams audiobooks without your account password. Choose Read and write so your listening position syncs.',
                )}
              </li>
            </Tips>

            <div className='flex justify-end pt-1'>
              <button
                type='submit'
                disabled={isConnecting || isDisconnecting || !url || !username || !password}
                className={clsx(
                  'btn btn-primary',
                  'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
                  'focus-visible:ring-primary/40 focus-visible:outline-hidden focus-visible:ring-2',
                  isConnecting && 'opacity-60',
                )}
              >
                {isConnecting ? (
                  <span className='loading loading-spinner loading-sm' />
                ) : (
                  _('Connect')
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default BookOrbitForm;
