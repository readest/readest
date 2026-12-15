// @vitest-environment node
import { describe, expect, test } from 'vitest';
import {
  computeOpdsCatalogContentId,
  opdsCatalogAdapter,
  OPDS_CATALOG_KIND,
  OPDS_CATALOG_SCHEMA_VERSION,
} from '@/services/sync/adapters/opdsCatalog';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import type { OPDSCatalog } from '@/types/opds';
import type { FieldEnvelope, Hlc, ReplicaRow } from '@/types/replica';

const sample: OPDSCatalog = {
  id: 'cid',
  contentId: 'cid',
  name: 'My Library',
  url: 'https://example.com/opds',
  description: 'A test catalog',
  icon: '📚',
  customHeaders: { 'X-Token': 'abc' },
  autoDownload: true,
  addedAt: 1700000000000,
};

const HLC = '00000000000-00000000-dev' as Hlc;
const env = <T>(v: T): FieldEnvelope<T> => ({ v, t: HLC, s: 'dev' });

const makeRow = (overrides: Partial<ReplicaRow> = {}): ReplicaRow => ({
  user_id: 'u',
  kind: OPDS_CATALOG_KIND,
  replica_id: 'cid',
  fields_jsonb: {
    name: env('My Library'),
    url: env('https://example.com/opds'),
    description: env('A test catalog'),
    icon: env('📚'),
    customHeaders: env({ 'X-Token': 'abc' }),
    autoDownload: env(true),
    addedAt: env(1700000000000),
  },
  manifest_jsonb: null,
  deleted_at_ts: null,
  reincarnation: null,
  updated_at_ts: HLC,
  schema_version: 1,
  ...overrides,
});

describe('opdsCatalogAdapter', () => {
  test('syncs the self-signed certificate choice, including an explicit false', () => {
    for (const allowSelfSignedCert of [true, false]) {
      const fields = opdsCatalogAdapter.pack({ ...sample, allowSelfSignedCert });
      expect(fields['allowSelfSignedCert']).toBe(allowSelfSignedCert);
      expect(opdsCatalogAdapter.unpack(fields).allowSelfSignedCert).toBe(allowSelfSignedCert);
      const row = makeRow();
      row.fields_jsonb['allowSelfSignedCert'] = env(allowSelfSignedCert);
      expect(opdsCatalogAdapter.unpackRow(row, '')?.allowSelfSignedCert).toBe(allowSelfSignedCert);
    }
    // A row published before the option existed leaves it unset (legacy = lenient).
    expect(opdsCatalogAdapter.unpackRow(makeRow(), '')?.allowSelfSignedCert).toBeUndefined();
  });

  test('round-trips showInBookshelf and bookshelfFeedUrl through pack, unpack, and unpackRow', () => {
    const withBookshelf: OPDSCatalog = {
      ...sample,
      showInBookshelf: true,
      bookshelfFeedUrl: 'https://example.com/opds/new',
    };
    const fields = opdsCatalogAdapter.pack(withBookshelf);
    expect(fields['showInBookshelf']).toBe(true);
    expect(fields['bookshelfFeedUrl']).toBe('https://example.com/opds/new');

    const unpacked = opdsCatalogAdapter.unpack(fields);
    expect(unpacked.showInBookshelf).toBe(true);
    expect(unpacked.bookshelfFeedUrl).toBe('https://example.com/opds/new');

    const row = makeRow();
    row.fields_jsonb['showInBookshelf'] = env(true);
    row.fields_jsonb['bookshelfFeedUrl'] = env('https://example.com/opds/new');
    const fromRow = opdsCatalogAdapter.unpackRow(row, '');
    expect(fromRow?.showInBookshelf).toBe(true);
    expect(fromRow?.bookshelfFeedUrl).toBe('https://example.com/opds/new');

    // Explicit false / empty string survive round-trip so toggling off syncs cross-device
    const clearedFields = opdsCatalogAdapter.pack({
      ...sample,
      showInBookshelf: false,
      bookshelfFeedUrl: '',
    });
    expect(clearedFields['showInBookshelf']).toBe(false);
    expect(clearedFields['bookshelfFeedUrl']).toBe('');
    const clearedUnpacked = opdsCatalogAdapter.unpack(clearedFields);
    expect(clearedUnpacked.showInBookshelf).toBe(false);
    expect(clearedUnpacked.bookshelfFeedUrl).toBe('');

    const clearedRow = makeRow();
    clearedRow.fields_jsonb['showInBookshelf'] = env(false);
    clearedRow.fields_jsonb['bookshelfFeedUrl'] = env('');
    const fromClearedRow = opdsCatalogAdapter.unpackRow(clearedRow, '');
    expect(fromClearedRow?.showInBookshelf).toBe(false);
    expect(fromClearedRow?.bookshelfFeedUrl).toBe('');

    // Absent fields stay undefined
    const plain = opdsCatalogAdapter.unpackRow(makeRow(), '');
    expect(plain?.showInBookshelf).toBeUndefined();
    expect(plain?.bookshelfFeedUrl).toBeUndefined();
  });

  test('pack omits showInBookshelf and bookshelfFeedUrl when undefined and emits false/empty string when explicitly cleared', () => {
    const untouchedFields = opdsCatalogAdapter.pack(sample);
    expect(untouchedFields).not.toHaveProperty('showInBookshelf');
    expect(untouchedFields).not.toHaveProperty('bookshelfFeedUrl');

    const clearedFields = opdsCatalogAdapter.pack({
      ...sample,
      showInBookshelf: false,
      bookshelfFeedUrl: '',
    });
    expect(clearedFields).toHaveProperty('showInBookshelf', false);
    expect(clearedFields).toHaveProperty('bookshelfFeedUrl', '');
  });

  test('applyRemoteCatalog preserves local showInBookshelf and bookshelfFeedUrl when older client omits those keys', () => {
    useCustomOPDSStore.setState({
      catalogs: [
        {
          ...sample,
          showInBookshelf: true,
          bookshelfFeedUrl: 'https://example.com/opds/new',
        },
      ],
      loading: false,
    });

    const olderClientRemote = opdsCatalogAdapter.unpackRow(
      makeRow({
        fields_jsonb: {
          ...makeRow().fields_jsonb,
          name: env('Renamed Library'),
        },
      }),
      '',
    )!;
    expect(olderClientRemote.showInBookshelf).toBeUndefined();
    expect(olderClientRemote.bookshelfFeedUrl).toBeUndefined();

    useCustomOPDSStore.getState().applyRemoteCatalog(olderClientRemote);
    const preserved = useCustomOPDSStore.getState().findByContentId('cid')!;
    expect(preserved.name).toBe('Renamed Library');
    expect(preserved.showInBookshelf).toBe(true);
    expect(preserved.bookshelfFeedUrl).toBe('https://example.com/opds/new');

    // Explicit false / '' from remote clears local values
    const clearedRow = makeRow({
      fields_jsonb: {
        ...makeRow().fields_jsonb,
        showInBookshelf: env(false),
        bookshelfFeedUrl: env(''),
      },
    });
    useCustomOPDSStore.getState().applyRemoteCatalog(opdsCatalogAdapter.unpackRow(clearedRow, '')!);
    const cleared = useCustomOPDSStore.getState().findByContentId('cid')!;
    expect(cleared.showInBookshelf).toBe(false);
    expect(cleared.bookshelfFeedUrl).toBe('');
  });

  test('kind + schemaVersion are stable constants', () => {
    expect(opdsCatalogAdapter.kind).toBe('opds_catalog');
    expect(opdsCatalogAdapter.schemaVersion).toBe(1);
    expect(OPDS_CATALOG_KIND).toBe('opds_catalog');
    expect(OPDS_CATALOG_SCHEMA_VERSION).toBe(1);
  });

  test('declares no `binary` capability — metadata-only kind', () => {
    expect(opdsCatalogAdapter.binary).toBeUndefined();
  });

  test('pack passes username + password through as plaintext (middleware encrypts)', () => {
    const withCreds: OPDSCatalog = { ...sample, username: 'alice', password: 'hunter2' };
    const fields = opdsCatalogAdapter.pack(withCreds);
    // Adapter is plaintext-in-plaintext-out. The publish-side
    // replicaCryptoMiddleware.encryptPackedFields wraps these in
    // cipher envelopes (or drops them if the session is locked)
    // before they reach fields_jsonb.
    expect(fields['username']).toBe('alice');
    expect(fields['password']).toBe('hunter2');
    expect(fields['name']).toBe('My Library');
    expect(fields['url']).toBe('https://example.com/opds');
  });

  test('declares encryptedFields = [username, password]', () => {
    expect(opdsCatalogAdapter.encryptedFields).toEqual(['username', 'password']);
  });

  test('pack ∘ unpack is identity for non-credential fields', async () => {
    const fields = opdsCatalogAdapter.pack(sample);
    const out = opdsCatalogAdapter.unpack(fields);
    expect(out.name).toBe(sample.name);
    expect(out.url).toBe(sample.url);
    expect(out.description).toBe(sample.description);
    expect(out.icon).toBe(sample.icon);
    expect(out.customHeaders).toEqual(sample.customHeaders);
    expect(out.autoDownload).toBe(true);
    expect(out.addedAt).toBe(sample.addedAt);
  });

  test('computeId returns the contentId', async () => {
    const id = await opdsCatalogAdapter.computeId(sample);
    expect(id).toBe('cid');
  });

  test('unpackRow rebuilds the catalog from CRDT envelopes', () => {
    const row = makeRow();
    const out = opdsCatalogAdapter.unpackRow(row, '');
    expect(out).not.toBeNull();
    expect(out!.id).toBe('cid');
    expect(out!.contentId).toBe('cid');
    expect(out!.name).toBe('My Library');
    expect(out!.url).toBe('https://example.com/opds');
    expect(out!.autoDownload).toBe(true);
  });

  test('unpackRow returns null when name or url is missing', () => {
    const noName = makeRow({ fields_jsonb: { url: env('https://x') } });
    expect(opdsCatalogAdapter.unpackRow(noName, '')).toBeNull();

    const noUrl = makeRow({ fields_jsonb: { name: env('x') } });
    expect(opdsCatalogAdapter.unpackRow(noUrl, '')).toBeNull();
  });

  test('round-trips sortOrder so a manual drag order syncs cross-device', () => {
    const fields = opdsCatalogAdapter.pack({ ...sample, sortOrder: 2 });
    expect(opdsCatalogAdapter.unpack(fields).sortOrder).toBe(2);

    const row = makeRow({
      fields_jsonb: { ...makeRow().fields_jsonb, sortOrder: env(2) },
    });
    expect(opdsCatalogAdapter.unpackRow(row, '')!.sortOrder).toBe(2);
  });

  test('sortOrder 0 survives the round trip', () => {
    // Guards against a truthiness check swallowing the first slot.
    const fields = opdsCatalogAdapter.pack({ ...sample, sortOrder: 0 });
    expect(opdsCatalogAdapter.unpack(fields).sortOrder).toBe(0);

    const row = makeRow({
      fields_jsonb: { ...makeRow().fields_jsonb, sortOrder: env(0) },
    });
    expect(opdsCatalogAdapter.unpackRow(row, '')!.sortOrder).toBe(0);
  });

  test('omits sortOrder entirely for never-dragged catalogs', () => {
    expect(opdsCatalogAdapter.pack(sample)).not.toHaveProperty('sortOrder');
    expect(opdsCatalogAdapter.unpackRow(makeRow(), '')!.sortOrder).toBeUndefined();
  });

  test('unpackRow surfaces the reincarnation token', () => {
    const row = makeRow({ reincarnation: 'rev1' });
    const out = opdsCatalogAdapter.unpackRow(row, '');
    expect(out!.reincarnation).toBe('rev1');
  });
});

describe('computeOpdsCatalogContentId', () => {
  test('is stable under whitespace and case differences in URL', () => {
    const a = computeOpdsCatalogContentId('https://Example.com/OPDS/');
    const b = computeOpdsCatalogContentId('  https://example.com/opds/  ');
    expect(a).toBe(b);
  });

  test('different URLs produce different ids', () => {
    const a = computeOpdsCatalogContentId('https://example.com/opds');
    const b = computeOpdsCatalogContentId('https://example.com/feed');
    expect(a).not.toBe(b);
  });
});
