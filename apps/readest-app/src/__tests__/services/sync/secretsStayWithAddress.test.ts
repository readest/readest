// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ unlocked: true, ciphers: 0 }));
vi.mock('@/libs/crypto/session', () => ({
  cryptoSession: {
    isUnlocked: () => session.unlocked,
    // A new ciphertext each time, as with a random IV.
    encryptField: async (value: string) => ({
      c: `${++session.ciphers}:${value}`,
      i: 'iv',
      s: 'salt',
      alg: 'test',
      h: 'hash',
    }),
    decryptField: async ({ c }: { c: string }) => c.slice(c.indexOf(':') + 1),
  },
}));
vi.mock('@/services/sync/passphraseGate', () => ({
  ensurePassphraseUnlocked: vi.fn(async () => {}),
  rememberVerificationSample: vi.fn(),
}));
vi.mock('@/utils/access', () => ({ getUserID: async () => 'user' }));
vi.mock('@/services/sync/replicaSync', () => ({ getReplicaSync: vi.fn() }));

import { HlcGenerator, mergeReplica } from '@/libs/crdt';
import { validateRow } from '@/libs/replicaSchemas';
import { customTranslatorAdapter } from '@/services/sync/adapters/customTranslator';
import { customTTSAdapter } from '@/services/sync/adapters/customTTS';
import { ensurePassphraseUnlocked } from '@/services/sync/passphraseGate';
import { replicaPullAndApply, type ReplicaLocalRecord } from '@/services/sync/replicaPullAndApply';
import {
  clearReplicaAdapters,
  registerReplicaAdapter,
  type ReplicaAdapter,
} from '@/services/sync/replicaRegistry';
import { getReplicaSync } from '@/services/sync/replicaSync';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { useCustomTTSStore } from '@/store/customTTSStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { FieldEnvelope, ReplicaRow } from '@/types/replica';
import type { SystemSettings } from '@/types/settings';

const HOME = 'https://home.example/v1';
const OTHER = 'https://other.example/v1';

type Secrets = { apiKey?: string; customHeaders?: Record<string, string> };
type Entry = ReplicaLocalRecord & Secrets & { id: string; baseUrl?: string };

interface Kind {
  adapter: ReplicaAdapter<Entry>;
  list(): Entry[];
  setList(list: Entry[]): void;
  add(input: Partial<Entry>): Entry;
  update(id: string, patch: Partial<Entry>): void;
  applyRemote(entry: Entry): void;
}

const translators: Kind = {
  adapter: customTranslatorAdapter as unknown as ReplicaAdapter<Entry>,
  list: () => useCustomTranslatorStore.getState().translators,
  setList: (list) => useCustomTranslatorStore.setState({ translators: list as never }),
  add: (input) =>
    useCustomTranslatorStore
      .getState()
      .addTranslator({ type: 'openai-compatible', name: 'Mine', model: 'm', ...input }),
  update: (id, patch) => useCustomTranslatorStore.getState().updateTranslator(id, patch),
  applyRemote: (entry) => useCustomTranslatorStore.getState().applyRemoteTranslator(entry as never),
};

const voices: Kind = {
  adapter: customTTSAdapter as unknown as ReplicaAdapter<Entry>,
  list: () => useCustomTTSStore.getState().services,
  setList: (list) => useCustomTTSStore.setState({ services: list as never }),
  add: (input) =>
    useCustomTTSStore.getState().addService({ name: 'Mine', baseUrl: HOME, model: 'm', ...input }),
  update: (id, patch) => useCustomTTSStore.getState().updateService(id, patch),
  applyRemote: (entry) => useCustomTTSStore.getState().applyRemoteService(entry as never),
};

/** `locked`: credentials sync is on, but the passphrase was not entered here. */
type Credentials = 'synced' | 'locked' | 'off';

describe.each([
  ['custom translators', translators],
  ['custom voices', voices],
])('secrets of %s stay with their address', (_name, kind) => {
  let server: ReplicaRow | null;
  let clock = 0;

  const device = (name: string, credentials: Credentials) => {
    const hlc = new HlcGenerator(name, () => ++clock);
    const manager = {
      markDirty: (row: ReplicaRow) => {
        expect(validateRow(row)).toEqual({ ok: true });
        server = server ? mergeReplica(server, row) : row;
      },
    };
    let saved: Entry[] = [];
    /** Runs `use` with the stores and the session as they are on this device. */
    const on = async (use: () => void | Promise<void>, how = credentials) => {
      session.unlocked = how === 'synced';
      useSettingsStore.setState({
        settings: { syncCategories: { credentials: how !== 'off' } } as unknown as SystemSettings,
      });
      vi.mocked(getReplicaSync).mockReturnValue({ manager, hlc, deviceId: name } as never);
      kind.setList(saved);
      await use();
      await new Promise((resolve) => setTimeout(resolve));
      saved = kind.list();
    };
    return {
      on,
      add: (input: Partial<Entry>) => on(() => void kind.add({ baseUrl: HOME, ...input })),
      edit: (patch: Partial<Entry>, how?: Credentials) =>
        on(() => kind.update(saved[0]!.id, patch), how),
      pull: (how?: Credentials) =>
        on(
          () =>
            replicaPullAndApply<Entry>({
              adapter: kind.adapter,
              pull: async () => [structuredClone(server!)],
              findByContentId: (id) => kind.list().find((entry) => entry.id === id),
              applyRemote: kind.applyRemote,
              softDeleteByContentId: () => {},
              createBundleDir: async () => '',
              queueReplicaDownload: () => null,
              filesExist: async () => true,
            }),
          how,
        ),
      has: () => {
        const { baseUrl, apiKey, customHeaders } = saved[0]!;
        return { baseUrl, apiKey, customHeaders };
      },
    };
  };

  const SECRETS: Secrets = { apiKey: 'home-key', customHeaders: { 'X-Token': 'home' } };
  const NEW_SECRETS: Secrets = { apiKey: 'other-key', customHeaders: { 'X-Token': 'other' } };
  const NONE: Secrets = { apiKey: undefined, customHeaders: undefined };

  beforeAll(() => {
    clearReplicaAdapters();
    registerReplicaAdapter(kind.adapter);
  });
  afterAll(clearReplicaAdapters);
  beforeEach(() => {
    server = null;
    clock = 1_700_000_000_000;
  });

  it.each<Credentials>([
    'locked',
    'off',
  ])('keeps them from an address set by a device that sends none (%s)', async (credentials) => {
    const first = device('first', 'synced');
    const second = device('second', credentials);
    await first.add(SECRETS);
    await second.pull();
    await second.edit({ baseUrl: OTHER, ...NEW_SECRETS });
    await first.pull();
    expect(first.has()).toEqual({ baseUrl: OTHER, ...NONE });
    // Nor on a device that gets them from the server only.
    const third = device('third', 'synced');
    await third.pull();
    expect(third.has()).toEqual({ baseUrl: OTHER, ...NONE });
  });

  it.each<Credentials>([
    'locked',
    'off',
  ])('leaves the new ones on the device that set the address (%s)', async (credentials) => {
    const second = device('second', credentials);
    await device('first', 'synced').add(SECRETS);
    await second.pull();
    await second.edit({ baseUrl: OTHER, ...NEW_SECRETS });
    await second.pull();
    expect(second.has()).toEqual({ baseUrl: OTHER, ...NEW_SECRETS });
    // Also once it can read what the server has.
    await second.pull('synced');
    expect(second.has()).toEqual({ baseUrl: OTHER, ...NEW_SECRETS });
  });

  it('brings the new ones to the other devices once they are sent', async () => {
    const first = device('first', 'synced');
    const second = device('second', 'locked');
    await first.add(SECRETS);
    await second.pull();
    await second.edit({ baseUrl: OTHER, ...NEW_SECRETS });
    await first.pull();
    await second.edit({ name: 'Renamed' }, 'synced');
    await first.pull();
    expect(first.has()).toEqual({ baseUrl: OTHER, ...NEW_SECRETS });
  });

  it('keeps them from an address set by a device that never received them', async () => {
    const first = device('first', 'synced');
    const second = device('second', 'locked');
    await first.add(SECRETS);
    await second.pull();
    await second.edit({ baseUrl: OTHER, apiKey: 'other-key' }, 'synced');
    await first.pull();
    expect(first.has()).toEqual({ baseUrl: OTHER, apiKey: 'other-key', customHeaders: undefined });
  });

  // Neither of the two that move it can send secrets, and the second one never
  // saw the first address.
  it('keeps them from an address between two moves', async () => {
    const first = device('first', 'synced');
    const second = device('second', 'locked');
    const third = device('third', 'off');
    await first.add(SECRETS);
    await second.pull();
    await second.edit({ baseUrl: OTHER });
    await third.pull();
    const stale = device('stale', 'off');
    await stale.pull();
    await third.edit({ baseUrl: 'https://last.example/v1' });
    await stale.edit({ name: 'Renamed' });
    const fresh = device('fresh', 'synced');
    await fresh.pull();
    expect(fresh.has()).toEqual({ baseUrl: OTHER, ...NONE });
  });

  it('brings them back when the address comes back', async () => {
    const first = device('first', 'synced');
    const second = device('second', 'locked');
    await first.add(SECRETS);
    await second.pull();
    await second.edit({ baseUrl: OTHER });
    await first.pull();
    await second.edit({ baseUrl: HOME });
    await first.pull();
    expect(first.has()).toEqual({ baseUrl: HOME, ...SECRETS });
  });

  it('asks for the passphrase again when the address comes back', async () => {
    const first = device('first', 'synced');
    const second = device('second', 'locked');
    await first.add(SECRETS);
    await first.pull();
    await second.pull();
    await second.edit({ baseUrl: OTHER });
    await first.pull();
    await second.edit({ baseUrl: HOME });
    vi.mocked(ensurePassphraseUnlocked).mockImplementationOnce(async () => {
      session.unlocked = true;
    });
    await first.pull('locked');
    expect(first.has()).toEqual({ baseUrl: HOME, ...SECRETS });
  });

  it('come back with an address whose change was never sent', async () => {
    const own = device('own', 'synced');
    await own.add(SECRETS);
    await own.pull();
    const unchanged = server;
    await own.edit({ baseUrl: OTHER, ...NEW_SECRETS });
    server = unchanged;
    await own.pull();
    expect(own.has()).toEqual({ baseUrl: HOME, ...SECRETS });
  });

  it('leaves new headers alone that replace cleared ones at another address', async () => {
    const second = device('second', 'locked');
    await device('first', 'synced').add(SECRETS);
    await second.pull('synced');
    await second.edit({ customHeaders: {} });
    await second.edit({ baseUrl: OTHER, ...NEW_SECRETS });
    await second.pull();
    expect(second.has()).toEqual({ baseUrl: OTHER, ...NEW_SECRETS });
  });

  /** The server's row as a version without this check leaves it. */
  const asOlderVersion = (stamp?: FieldEnvelope) => {
    for (const { v } of Object.values(server!.fields_jsonb)) {
      if (v && typeof v === 'object') delete (v as { o?: string }).o;
    }
    if (stamp) server!.fields_jsonb['originChanged'] = stamp;
    else delete server!.fields_jsonb['originChanged'];
  };

  it('protects those an older version sent', async () => {
    const first = device('first', 'synced');
    const second = device('second', 'off');
    await first.add(SECRETS);
    asOlderVersion();
    const third = device('third', 'synced');
    await third.pull();
    expect(third.has()).toEqual({ baseUrl: HOME, ...SECRETS });
    await second.pull();
    await second.edit({ baseUrl: OTHER });
    for (const reader of [first, device('fourth', 'synced')]) {
      await reader.pull();
      expect(reader.has()).toEqual({ baseUrl: OTHER, ...NONE });
    }
  });

  it('takes those an older version sent with its new address', async () => {
    const first = device('first', 'synced');
    const second = device('second', 'off');
    const older = device('older', 'synced');
    await first.add(SECRETS);
    await second.pull();
    await second.edit({ baseUrl: 'https://between.example/v1' });
    const stamp = server!.fields_jsonb['originChanged'];
    await older.pull();
    await older.edit({ baseUrl: OTHER, ...NEW_SECRETS });
    asOlderVersion(stamp);
    await first.pull();
    expect(first.has()).toEqual({ baseUrl: OTHER, ...NEW_SECRETS });
  });

  it('keeps them through a rename and another path at the same server', async () => {
    const first = device('first', 'synced');
    const second = device('second', 'off');
    await first.add(SECRETS);
    await second.pull();
    await second.edit({ apiKey: 'own-key' });
    await second.edit({ name: 'Renamed' });
    const moved = 'https://home.example/api/v1';
    await second.edit({ baseUrl: moved });
    await first.pull();
    expect(first.has()).toEqual({ baseUrl: moved, ...SECRETS });
    // A device that keeps its secrets to itself has only its own.
    await second.pull();
    expect(second.has()).toEqual({ baseUrl: moved, apiKey: 'own-key', customHeaders: undefined });
  });
});
