/**
 * Settings publish/apply orchestration. Sits between useSettingsStore
 * and the replica-sync pipeline so per-field LWW works on bundled
 * SystemSettings preferences.
 *
 * Push side: `publishSettingsIfChanged(settings)` runs after every
 * settingsStore save. It walks the whitelist, diffs against the
 * snapshot, and emits a single replica upsert with only the changed
 * fields. There are three tracking flavors:
 *   * Plain settings diff against an in-memory `lastPublishedFields`
 *     snapshot, seeded from disk at boot (see `initSettingsSync`).
 *   * Encrypted paths use a SHA-256 hash of the value as the snapshot
 *     (persisted in localStorage so refresh-after-credential-set doesn't
 *     re-fire the prompt). When the diff includes a new non-empty
 *     encrypted value AND the CryptoSession is locked, we proactively
 *     trigger the passphrase gate — the moment the user opts into
 *     encrypted-credential sync.
 *   * Credential connection metadata (`CONNECTION_PATHS`: serverUrl,
 *     endpoint, rootPath, ...) is plaintext but push-hash tracked like
 *     the encrypted fields rather than disk-seeded, so a URL configured
 *     before it was ever published still reaches the other devices
 *     alongside its credentials (#5141).
 *
 * Pull side: `applyRemoteSettings(record)` merges a remote partial
 * into useSettingsStore, persists, and updates both snapshots so the
 * post-save publish hook sees no diff and we don't echo the remote
 * update back at the server.
 *
 * Users who never use credential-bearing features (kosync, readwise,
 * hardcover, OPDS-with-creds) never see the passphrase prompt: every
 * encrypted path's snapshot is empty / matches "" so the diff doesn't
 * include them.
 */
import type { SystemSettings } from '@/types/settings';
import type { EnvConfigType } from '@/services/environment';
import { useSettingsStore } from '@/store/settingsStore';
import { publishReplicaUpsert } from '@/services/sync/replicaPublish';
import { getReplicaSync } from '@/services/sync/replicaSync';
import {
  SETTINGS_DICTIONARY_FIELDS,
  SETTINGS_ENCRYPTED_FIELDS,
  SETTINGS_KIND,
  SETTINGS_REPLICA_ID,
  SETTINGS_WHITELIST,
  readPath,
  writePath,
  type SettingsRemoteRecord,
} from '@/services/sync/adapters/settings';
import { cryptoSession } from '@/libs/crypto/session';
import { ensurePassphraseUnlocked } from '@/services/sync/passphraseGate';
import { isCredentialsSyncEnabled, isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useReaderStore } from '@/store/readerStore';
import {
  withConnectionForgotten,
  type ForgettableConnection,
} from '@/services/sync/cloudSyncProvider';

const ENCRYPTED_PATHS: ReadonlySet<string> = new Set(SETTINGS_ENCRYPTED_FIELDS);
const DICTIONARY_PATHS: ReadonlySet<string> = new Set(SETTINGS_DICTIONARY_FIELDS);

/**
 * Plaintext connection metadata that belongs to a credential-bearing group
 * (webdav.serverUrl / rootPath, s3.endpoint / region / bucket,
 * kosync.serverUrl, readwise.baseUrl). Derived as: whitelisted, not itself
 * encrypted, but sharing a top-level group with an encrypted field.
 *
 * These use the same persisted push-hash tracking as the encrypted fields
 * (see below) rather than the disk-seeded `lastPublishedFields` snapshot. The
 * snapshot marks any value already on disk at boot as "already published", so
 * a URL that was configured before it entered the sync whitelist (#4810) — or
 * before localStorage recorded a push — would be stranded on one device while
 * its credentials (which have no stored hash, so they DO publish) sync to the
 * others: the peer receives username/password but not the server URL (#5141).
 * Hash tracking lets a never-published URL publish on the next save so it
 * reunites with its credentials. Empty values stay local, mirroring the
 * encrypted-field rule.
 */
const CREDENTIAL_GROUPS: ReadonlySet<string> = new Set(
  SETTINGS_ENCRYPTED_FIELDS.map((path) => path.split('.')[0]!),
);
const CONNECTION_PATHS: ReadonlySet<string> = new Set(
  SETTINGS_WHITELIST.filter(
    (path) => !ENCRYPTED_PATHS.has(path) && CREDENTIAL_GROUPS.has(path.split('.')[0]!),
  ),
);

const HASH_KEY_PREFIX = 'readest_settings_pushed_hash_v1:';
const CIPHER_KEY = 'readest_settings_last_seen_cipher_v1';

/**
 * Whitelisted paths whose auto-publish is suppressed unless an explicit
 * caller opts in. The motivating field is
 * `dictionarySettings.providerOrder`: it must only ship cross-device
 * on user-driven actions (drag-drop reorder, dict import, dict delete,
 * web-search add). Auto-mutations from `applyRemoteDictionary`,
 * `softDeleteByContentId`, `loadCustomDictionaries` reconciliation,
 * and ordinary saveSettings calls should NEVER republish providerOrder
 * — otherwise a fresh device's local append-on-pull or orphan-rescue
 * order would overwrite the authoritative cross-device order under
 * per-field LWW.
 *
 * Disk-priming (see `initSettingsSync`) prevents the boot-time
 * overwrite case; this gate is the second line of defense, ensuring
 * subsequent auto-mutations also stay local.
 */
const PATHS_REQUIRING_EXPLICIT_PUBLISH: ReadonlySet<string> = new Set([
  'dictionarySettings.providerOrder',
]);
const explicitPublishPending = new Set<string>();

/**
 * Mark `dictionarySettings.providerOrder` as eligible for the next
 * `publishSettingsIfChanged` pass. Consumed (cleared) by any subsequent
 * publish pass — the opt-in is per-action, not sticky, so call this
 * immediately before the `setSettings` that should carry the order
 * change to the wire.
 */
export const markExplicitProviderOrderPublish = (): void => {
  explicitPublishPending.add('dictionarySettings.providerOrder');
};

/**
 * Publish passes still running. A Forget waits for them so its cleared
 * values are stamped after anything a pass read before the Forget (#7799).
 */
const inFlightPasses = new Set<Promise<void>>();

/**
 * The field whose being empty in a remote patch means "this connection was
 * forgotten": a connect always sets it, and a cleared value is published only
 * by Forget.
 */
const FORGOTTEN_CONNECTION_MARKERS: Record<ForgettableConnection, string> = {
  webdav: 'serverUrl',
  s3: 'endpoint',
};

/**
 * A device still syncing through a connection another device forgot keeps
 * its own copy, rather than having its sync cut off by a remote change it
 * never saw. Devices not using it drop the copy as usual.
 */
const keepConnectionsInUse = (
  patch: Partial<SystemSettings>,
  current: SystemSettings,
): Partial<SystemSettings> => {
  let out = patch;
  for (const [kind, marker] of Object.entries(FORGOTTEN_CONNECTION_MARKERS)) {
    const key = kind as ForgettableConnection;
    const incoming = patch[key] as Record<string, unknown> | undefined;
    if (current[key]?.enabled && incoming?.[marker] === '') {
      out = { ...out };
      delete out[key];
    }
  }
  return out;
};

/**
 * In-memory snapshot for plaintext (non-encrypted) whitelisted paths.
 * Primed at app boot from the on-disk settings (see
 * `initSettingsSync(initialSettings)`) so the very first
 * setSettings(disk_default) call at boot doesn't diff every field
 * against `undefined` and overwrite the cross-device authoritative
 * server state with the local default values.
 */
const lastPublishedFields = new Map<string, unknown>();

const equalShallow = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
};

const isMeaningful = (value: unknown): boolean => {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.length > 0;
  return true;
};

const sha256Hex = async (value: unknown): Promise<string> => {
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    // SSR / test env without WebCrypto: fall back to the raw string.
    // The diff still works (just no privacy benefit), and the only
    // place we'd compare against persisted hashes is in a real browser.
    return str;
  }
  const buf = new TextEncoder().encode(str);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex;
};

const safeLocalStorage = (): Storage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

const getStoredEncryptedHash = (path: string): string | null => {
  const ls = safeLocalStorage();
  if (!ls) return null;
  try {
    return ls.getItem(HASH_KEY_PREFIX + path);
  } catch {
    return null;
  }
};

const setStoredEncryptedHash = (path: string, hash: string): void => {
  const ls = safeLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(HASH_KEY_PREFIX + path, hash);
  } catch {
    /* ignore quota / private mode */
  }
};

/**
 * Auto-recovery hook for the orphaned-cipher case: when the orchestrator
 * tells us a row's cipher referenced a saltId that's no longer in
 * `replica_keys` (server-side reset out of band), clear the published
 * hash for those paths. The next saveSettings will see the local
 * plaintext as "never published" → re-encrypts under the current
 * (post-reset) salt → overwrites the orphan cipher on the server.
 *
 * Safe no-op when the path isn't tracked or localStorage is
 * unavailable.
 */
export const clearStoredEncryptedHashes = (paths: readonly string[]): void => {
  const ls = safeLocalStorage();
  if (!ls) return;
  for (const path of paths) {
    try {
      ls.removeItem(HASH_KEY_PREFIX + path);
    } catch {
      /* ignore */
    }
  }
};

export const getStoredLastSeenCipher = (): Record<string, string> => {
  const ls = safeLocalStorage();
  if (!ls) return {};
  try {
    const raw = ls.getItem(CIPHER_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
};

const setStoredLastSeenCipher = (val: Record<string, string>): void => {
  const ls = safeLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(CIPHER_KEY, JSON.stringify(val));
  } catch {
    /* ignore */
  }
};

export const publishSettingsIfChanged = (settings: SystemSettings): Promise<void> => {
  const pass = runPublishPass(settings);
  inFlightPasses.add(pass);
  const done = () => inFlightPasses.delete(pass);
  pass.then(done, done);
  return pass;
};

/**
 * Push the settings changes published so far, for a caller about to reload
 * the page: the reload would drop the passes still running and the debounced
 * push of their row.
 */
export const flushSettingsPublish = async (): Promise<void> => {
  await Promise.allSettled([...inFlightPasses]);
  await getReplicaSync()?.manager.flush();
};

/**
 * Publish a Forget (#7799): the connection's whitelisted fields at their
 * reset values. The cleared login ships as empty values even with
 * credentials sync off or the session locked, since an empty value carries
 * no secret; every other credential stays behind those gates. Recording the
 * push-hashes keeps the next ordinary pass from seeing a change.
 */
export const publishConnectionForget = async (kind: ForgettableConnection): Promise<void> => {
  await Promise.allSettled([...inFlightPasses]);
  // The reset itself, not the live store: a connection saved during the wait
  // must not ride this upload with a blanked login. It publishes below.
  const settings = withConnectionForgotten(useSettingsStore.getState().settings, kind);
  const paths = SETTINGS_WHITELIST.filter((path) => path.startsWith(`${kind}.`));
  const patch: Record<string, unknown> = {};
  for (const path of paths) writePath(patch, path, readPath(settings, path));
  const record: SettingsRemoteRecord = {
    name: 'singleton',
    patch: patch as Partial<SystemSettings>,
  };
  const clearedLogin = paths.filter((path) => ENCRYPTED_PATHS.has(path));
  await publishReplicaUpsert(SETTINGS_KIND, record, SETTINGS_REPLICA_ID, undefined, clearedLogin);
  for (const path of paths) {
    setStoredEncryptedHash(path, await sha256Hex(readPath(settings, path)));
  }
  void publishSettingsIfChanged(useSettingsStore.getState().settings);
};

const runPublishPass = async (settings: SystemSettings): Promise<void> => {
  // Pass 1: figure out what's changed. Plaintext paths use the
  // in-memory snapshot; encrypted paths AND credential connection
  // metadata compare against the persisted SHA-256 hash so
  // refresh-after-credential-set doesn't mistake a re-load for a fresh
  // change (and a never-published URL isn't stranded — see #5141).
  const plainChanged: Record<string, unknown> = {};
  const connectionChanged: Array<{ path: string; value: unknown; hash: string }> = [];
  const encryptedChanged: Array<{ path: string; value: unknown; hash: string }> = [];
  let hasNewEncryptedContent = false;

  // Credentials meta-toggle (default OFF). When the user hasn't opted
  // in, every ENCRYPTED_PATH is short-circuited here so the diff loop
  // never produces an entry for it, the proactive passphrase gate is
  // never triggered, and stored encrypted-hashes stay untouched. The
  // belt-and-braces filter in `publishReplicaUpsert` would still drop
  // the field at the wire, but doing it here also avoids the prompt.
  const credentialsSync = isCredentialsSyncEnabled();
  // Dictionaries toggle (default ON). Dictionary preferences ride this
  // row for transport but belong to the 'dictionary' category, so a user
  // who turned Dictionaries off keeps provider order / enable flags /
  // web searches local while the rest of the bundle keeps syncing (#5465).
  const dictionarySync = isSyncCategoryEnabled('dictionary');

  for (const path of SETTINGS_WHITELIST) {
    const current = readPath(settings, path);
    if (current === undefined) continue;
    if (!dictionarySync && DICTIONARY_PATHS.has(path)) continue;

    if (ENCRYPTED_PATHS.has(path)) {
      if (!credentialsSync) continue;
      // Skip empty / cleared credentials entirely — there's nothing
      // useful to encrypt and pushing a plaintext "" would make the
      // server-side schema mix cipher envelopes with bare empty
      // strings for the same field. Local-clear stays local; only an
      // explicit Forget publishes a cleared value (publishConnectionForget).
      if (!isMeaningful(current)) continue;
      const currentHash = await sha256Hex(current);
      if (currentHash === getStoredEncryptedHash(path)) continue;
      encryptedChanged.push({ path, value: current, hash: currentHash });
      hasNewEncryptedContent = true;
    } else if (CONNECTION_PATHS.has(path)) {
      // Credential connection metadata: tracked by a persisted push-hash like
      // the encrypted fields (NOT the disk-seeded snapshot) so a URL that was
      // configured before it was ever published still reaches the other
      // devices alongside its credentials (#5141). Empty values stay local.
      if (!isMeaningful(current)) continue;
      const currentHash = await sha256Hex(current);
      if (currentHash === getStoredEncryptedHash(path)) continue;
      connectionChanged.push({ path, value: current, hash: currentHash });
    } else {
      // Auto-mutation gate: paths in PATHS_REQUIRING_EXPLICIT_PUBLISH
      // (currently dictionarySettings.providerOrder) only ship when a
      // user-action caller marked them via markExplicitProviderOrderPublish.
      // Without this, automatic local mutations (replica pull adding
      // newly-arrived dicts, orphan-rescue inserting missing ids,
      // tombstone scrubbing removing stale entries) would diff against
      // lastPublishedFields and republish the local view of order with
      // a fresh HLC, overwriting the authoritative cross-device order
      // another device set under per-field LWW.
      if (PATHS_REQUIRING_EXPLICIT_PUBLISH.has(path) && !explicitPublishPending.has(path)) {
        continue;
      }
      const previous = lastPublishedFields.get(path);
      if (equalShallow(current, previous)) continue;
      plainChanged[path] = current;
      // Keep JSON snapshots independent of live settings mutated by editors.
      lastPublishedFields.set(path, JSON.parse(JSON.stringify(current)));
    }
  }

  // Consume the explicit-publish opt-in regardless of whether the field
  // actually diffed — the opt-in is per-action, not sticky. A subsequent
  // user reorder/import/delete must re-mark to publish again.
  for (const path of PATHS_REQUIRING_EXPLICIT_PUBLISH) {
    explicitPublishPending.delete(path);
  }

  if (
    Object.keys(plainChanged).length === 0 &&
    connectionChanged.length === 0 &&
    encryptedChanged.length === 0
  ) {
    return;
  }

  // Proactive prompt: only fire when the user has actually entered a
  // meaningful encrypted value (not just blanked out) AND we don't
  // have an unlocked session to encrypt it. This is the user's first
  // moment of opting into credential sync — show the modal.
  // Plaintext-only changes never trigger the prompt.
  if (hasNewEncryptedContent && !cryptoSession.isUnlocked()) {
    try {
      await ensurePassphraseUnlocked();
    } catch {
      // User cancelled. We still proceed with the publish below —
      // plaintext paths sync, encrypted paths get dropped on the
      // wire by the middleware. We deliberately do NOT update the
      // stored hash for encrypted paths in this case, so the next
      // save retries the prompt.
    }
  }

  // Build the patch and fire one upsert.
  const patch: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(plainChanged)) {
    writePath(patch, path, value);
  }
  for (const { path, value } of connectionChanged) {
    writePath(patch, path, value);
  }
  for (const { path, value } of encryptedChanged) {
    writePath(patch, path, value);
  }
  const record: SettingsRemoteRecord = {
    name: 'singleton',
    patch: patch as Partial<SystemSettings>,
  };
  // Awaited so a pass ends only once its fields are stamped (see inFlightPasses).
  await publishReplicaUpsert(SETTINGS_KIND, record, SETTINGS_REPLICA_ID);

  // Connection metadata is plaintext — its publish always ships, so record
  // its push-hash unconditionally.
  for (const { path, hash } of connectionChanged) {
    setStoredEncryptedHash(path, hash);
  }

  // Persist hashes for encrypted paths only when the session is
  // unlocked (the publish actually ships their values). Otherwise
  // the middleware drops them on the wire and we want the next save
  // to retry — so leave the stored hash stale.
  if (cryptoSession.isUnlocked()) {
    for (const { path, hash } of encryptedChanged) {
      setStoredEncryptedHash(path, hash);
    }
  }
};

/**
 * Merge a remote settings patch into the local store, persist it to
 * disk, and update both the in-memory plaintext snapshot AND the
 * persisted encrypted-hash snapshot so the post-save publish hook
 * doesn't echo the change back at the server. Also persists the
 * cipher fingerprint the orchestrator captured so the next pull
 * doesn't re-prompt for unchanged ciphers.
 */
export const applyRemoteSettings = (
  envConfig: EnvConfigType,
  record: SettingsRemoteRecord,
): void => {
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();

  // Persist cipher fingerprint regardless of patch content — the
  // orchestrator may attach a fingerprint update for fields that
  // were already in sync but whose ciphers rotated server-side.
  if (record.lastSeenCipher && Object.keys(record.lastSeenCipher).length > 0) {
    setStoredLastSeenCipher(record.lastSeenCipher);
  }

  // Dictionaries toggle (default ON): strip the dictionary-category
  // paths from an incoming patch when the user turned Dictionaries off.
  // The local plaintext copy survives untouched, and the paths are also
  // left out of the snapshot loop below so nothing echoes back (#5465).
  const categoryPatch = isSyncCategoryEnabled('dictionary')
    ? record.patch
    : stripDictionaryPaths(record.patch);

  if (!settings) return;
  // Applied before the snapshot loop below, so a kept connection's stored
  // push-hash still matches its value and is not uploaded again.
  const patch = keepConnectionsInUse(categoryPatch, settings);
  if (Object.keys(patch).length === 0) return;

  // Mark the incoming values as "already published" so the
  // post-save publish hook sees no diff and stays quiet.
  for (const path of SETTINGS_WHITELIST) {
    const v = readPath(patch, path);
    if (v === undefined) continue;
    if (ENCRYPTED_PATHS.has(path) || CONNECTION_PATHS.has(path)) {
      // Both are push-hash tracked; the stored hash mirrors the just-applied
      // plaintext so the post-save publish hook sees no diff.
      void sha256Hex(v).then((h) => setStoredEncryptedHash(path, h));
    } else {
      lastPublishedFields.set(path, JSON.parse(JSON.stringify(v)));
    }
  }

  const merged: SystemSettings = mergeSettings(settings, patch);
  setSettings(merged);
  saveSettings(envConfig, merged);

  // Mirror dictionarySettings into the customDictionaryStore so the
  // dictionary panel + reader popup re-render with the remote values
  // immediately. Without this, those views read from the store's own
  // cache (only refreshed on `loadCustomDictionaries` mount).
  if (patch.dictionarySettings) {
    useCustomDictionaryStore.getState().applyRemoteDictionarySettings(patch.dictionarySettings);
  }
  if (patch.globalViewSettings) useReaderStore.getState().leaveOldDefaults();
};

/**
 * Rebuild a remote patch without the dictionary-category paths. The
 * patch only ever carries whitelisted paths (the adapter builds it from
 * SETTINGS_WHITELIST), so walking the whitelist reproduces it exactly
 * minus the skipped entries — and drops now-empty parent groups so the
 * `Object.keys(patch).length === 0` early return still fires for a
 * dictionary-only row.
 */
const stripDictionaryPaths = (patch: Partial<SystemSettings>): Partial<SystemSettings> => {
  const out: Record<string, unknown> = {};
  for (const path of SETTINGS_WHITELIST) {
    if (DICTIONARY_PATHS.has(path)) continue;
    const v = readPath(patch, path);
    if (v === undefined) continue;
    writePath(out, path, v);
  }
  return out as Partial<SystemSettings>;
};

const mergeSettings = (current: SystemSettings, patch: Partial<SystemSettings>): SystemSettings => {
  // Top-level shallow merge plus single-level deep merges for the
  // nested groups the whitelist touches. If a future whitelist entry
  // points into a new top-level group, add the corresponding deep
  // merge here.
  const out: SystemSettings = { ...current, ...patch };
  if (patch.globalViewSettings) {
    out.globalViewSettings = { ...current.globalViewSettings, ...patch.globalViewSettings };
  }
  if (patch.globalReadSettings) {
    out.globalReadSettings = { ...current.globalReadSettings, ...patch.globalReadSettings };
  }
  if (patch.kosync) {
    out.kosync = { ...current.kosync, ...patch.kosync };
  }
  if (patch.bookorbit) {
    out.bookorbit = { ...current.bookorbit, ...patch.bookorbit };
  }
  if (patch.grimmory) {
    out.grimmory = { ...current.grimmory, ...patch.grimmory };
  }
  if (patch.readwise) {
    out.readwise = { ...current.readwise, ...patch.readwise };
  }
  if (patch.hardcover) {
    out.hardcover = { ...current.hardcover, ...patch.hardcover };
  }
  if (patch.notion) {
    out.notion = { ...current.notion, ...patch.notion };
  }
  if (patch.webdav) {
    // Only serverUrl / username / password / rootPath are whitelisted, so
    // the remote patch never carries the per-device fields (enabled,
    // deviceId, lastSyncedAt, sync sub-toggles). Spread-with-current
    // preserves them when the remote updates the synced connection fields.
    out.webdav = { ...current.webdav, ...patch.webdav };
  }
  if (patch.s3) {
    // Only endpoint / region / bucket / accessKeyId / secretAccessKey are
    // whitelisted, so the remote patch never carries the per-device fields
    // (enabled, deviceId, lastSyncedAt, providerSelectedAt, sub-toggles).
    // Spread-with-current preserves them when the remote updates the synced
    // connection fields.
    out.s3 = { ...current.s3, ...patch.s3 };
  }
  if (patch.dictionarySettings) {
    // `defaultProviderId` (last-used tab) is per-device — not in the
    // whitelist, so the remote patch never sends it. Spread-with-current
    // preserves it when the remote updates the synced sub-fields.
    out.dictionarySettings = { ...current.dictionarySettings, ...patch.dictionarySettings };
  }
  return out;
};

/**
 * Subscribe to settingsStore changes and run publishSettingsIfChanged
 * on every settings mutation. The diff inside the helper short-circuits
 * when no whitelisted field changed, so subscribing to the broad
 * "any state changed" feed is cheap. Reference-equality check on
 * `settings` filters out unrelated mutations (dialog open/close,
 * activeSettingsItemId, etc.) before we even hit the diff.
 *
 * Idempotent — second call is a no-op. Mount once at the Providers
 * root.
 */
let unsubscribe: (() => void) | null = null;
/**
 * Install the bundled-settings publisher.
 *
 * Pass the just-loaded disk settings to seed `lastPublishedFields`
 * with the values currently on disk. The seeding makes the first
 * post-install setSettings(disk_default) call (typically library
 * page's initLibrary) a diff-against-disk no-op rather than a "diff
 * against undefined → push every default" — without this, a
 * fresh-install Device B would clobber another device's authoritative
 * settings on the server with its own local defaults under per-field
 * LWW.
 *
 * Idempotent — subsequent calls are no-ops.
 */
export const initSettingsSync = (initialSettings?: SystemSettings): void => {
  if (unsubscribe) return;
  if (initialSettings) {
    for (const path of SETTINGS_WHITELIST) {
      const v = readPath(initialSettings, path);
      if (v === undefined) continue;
      // Encrypted paths and credential connection metadata both use the
      // persisted-hash mechanism that already survives reloads; only the
      // remaining plaintext paths need in-memory priming. (Seeding the
      // connection fields here is what stranded a configured-but-unpublished
      // URL — see CONNECTION_PATHS and #5141.)
      if (!ENCRYPTED_PATHS.has(path) && !CONNECTION_PATHS.has(path)) {
        lastPublishedFields.set(path, JSON.parse(JSON.stringify(v)));
      }
    }
  }
  unsubscribe = useSettingsStore.subscribe((state, prev) => {
    if (state.settings && state.settings !== prev?.settings) {
      void publishSettingsIfChanged(state.settings);
    }
  });
};

/**
 * Test seam — drop the snapshot + subscription between specs. Passes still
 * running finish first: one left running would read the hashes cleared here
 * and publish into the next spec (#7845).
 */
export const __resetSettingsSyncForTests = async (): Promise<void> => {
  await Promise.allSettled([...inFlightPasses]);
  lastPublishedFields.clear();
  explicitPublishPending.clear();
  inFlightPasses.clear();
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  const ls = safeLocalStorage();
  if (ls) {
    try {
      const keys: string[] = [];
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (k && (k.startsWith(HASH_KEY_PREFIX) || k === CIPHER_KEY)) keys.push(k);
      }
      for (const k of keys) ls.removeItem(k);
    } catch {
      /* ignore */
    }
  }
};
