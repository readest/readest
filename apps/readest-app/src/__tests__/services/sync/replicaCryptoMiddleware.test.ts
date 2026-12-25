// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { CryptoSession } from '@/libs/crypto/session';
import { HlcGenerator } from '@/libs/crdt';
import { ReplicaSyncManager } from '@/services/sync/replicaSyncManager';
import { eventDispatcher } from '@/utils/event';
import i18n from '@/i18n/i18n';
import {
  captureCipherTexts,
  cipherTextsChanged,
  collectDecryptSuccess,
  decryptRowFields,
  encryptPackedFields,
} from '@/services/sync/replicaCryptoMiddleware';
import { isCipherEnvelope } from '@/types/replica';
import type { CipherEnvelope, FieldsObject, Hlc, ReplicaRow } from '@/types/replica';
import type { ReplicaKeyRow } from '@/libs/replicaSyncClient';

const ITER = 1000;
const PBKDF2_ALG = 'pbkdf2-600k-sha256';

const bytesToBase64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
};

const makeSaltRow = (saltId: string, createdAt: string): ReplicaKeyRow => {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = (i + saltId.length) & 0xff;
  return { saltId, alg: PBKDF2_ALG, salt: bytesToBase64(bytes), createdAt };
};

class FakeClient {
  rows: ReplicaKeyRow[] = [];
  async listReplicaKeys(): Promise<ReplicaKeyRow[]> {
    return [...this.rows];
  }
  async createReplicaKey(): Promise<ReplicaKeyRow> {
    const row = makeSaltRow(`salt-${this.rows.length + 1}`, new Date().toISOString());
    this.rows.push(row);
    return row;
  }
  async forgetReplicaKeys(): Promise<void> {
    this.rows = [];
  }
}

const HLC = '00000000001-00000000-dev' as Hlc;
const wrapField = (v: unknown) => ({ v, t: HLC, s: 'dev' });

describe('replicaCryptoMiddleware', () => {
  let client: FakeClient;
  let session: CryptoSession;

  beforeEach(async () => {
    client = new FakeClient();
    session = new CryptoSession({ client, iterations: ITER });
  });

  describe('encryptPackedFields', () => {
    test('replaces named fields with cipher envelopes when unlocked', async () => {
      await session.setup('pw');
      const packed: Record<string, unknown> = { name: 'Public', password: 'hunter2' };
      await encryptPackedFields(packed, ['password'], session);
      expect(packed['name']).toBe('Public');
      expect(isCipherEnvelope(packed['password'])).toBe(true);
    });

    test('drops named fields when session is locked (no plaintext leak)', async () => {
      const packed: Record<string, unknown> = { name: 'Public', password: 'hunter2' };
      await encryptPackedFields(packed, ['password'], session);
      expect(packed['name']).toBe('Public');
      expect(packed['password']).toBeUndefined();
      expect('password' in packed).toBe(false);
    });

    test('skips empty / undefined values without erroring', async () => {
      await session.setup('pw');
      const packed: Record<string, unknown> = { name: 'X', password: '', username: undefined };
      await encryptPackedFields(packed, ['password', 'username'], session);
      expect(packed['password']).toBe('');
      expect(packed['username']).toBeUndefined();
    });

    test('no-op when encryptedFields is undefined or empty', async () => {
      await session.setup('pw');
      const packed: Record<string, unknown> = { password: 'hunter2' };
      await encryptPackedFields(packed, undefined, session);
      expect(packed['password']).toBe('hunter2');
      await encryptPackedFields(packed, [], session);
      expect(packed['password']).toBe('hunter2');
    });
  });

  describe('decryptRowFields', () => {
    test('replaces cipher envelope values with plaintext when unlocked', async () => {
      await session.setup('pw');
      const cipher = await session.encryptField('hunter2');
      const fields: FieldsObject = {
        name: wrapField('Public'),
        password: wrapField(cipher),
      };
      await decryptRowFields(fields, ['password'], session);
      expect((fields['name'] as { v: unknown }).v).toBe('Public');
      expect((fields['password'] as { v: unknown }).v).toBe('hunter2');
    });

    test('drops the field on locked session (preserves local plaintext at the merge layer)', async () => {
      // Encrypt with one session, decrypt with another that's locked.
      const writer = new CryptoSession({ client, iterations: ITER });
      await writer.setup('pw');
      const cipher = await writer.encryptField('secret');

      const reader = new CryptoSession({ client, iterations: ITER });
      const fields: FieldsObject = { password: wrapField(cipher) };
      await decryptRowFields(fields, ['password'], reader);
      expect(fields['password']).toBeUndefined();
    });

    test('locked session + onLocked callback unlocks then decrypts', async () => {
      // Writer creates the cipher payload under one passphrase.
      const writer = new CryptoSession({ client, iterations: ITER });
      await writer.setup('correct');
      const cipher = await writer.encryptField('secret');

      // Reader starts locked but has the same backing FakeClient (so
      // it can find the salt). The onLocked callback unlocks the
      // reader with the right passphrase — the middleware should
      // detect the now-unlocked state and decrypt.
      const reader = new CryptoSession({ client, iterations: ITER });
      const onLocked = vi.fn(async () => {
        await reader.unlock('correct');
      });
      const fields: FieldsObject = {
        password: wrapField(cipher),
        username: wrapField(await writer.encryptField('alice')),
      };
      await decryptRowFields(fields, ['username', 'password'], reader, { onLocked });
      // Callback fired exactly once even though there are two cipher
      // fields — once unlocked, the second field decrypts directly.
      expect(onLocked).toHaveBeenCalledTimes(1);
      expect((fields['username'] as { v: unknown }).v).toBe('alice');
      expect((fields['password'] as { v: unknown }).v).toBe('secret');
    });

    test('onLocked rejection drops the cipher fields cleanly', async () => {
      const writer = new CryptoSession({ client, iterations: ITER });
      await writer.setup('pw');
      const cipher = await writer.encryptField('secret');

      const reader = new CryptoSession({ client, iterations: ITER });
      const onLocked = vi.fn(async () => {
        throw new Error('user cancelled');
      });
      const fields: FieldsObject = { password: wrapField(cipher) };
      await decryptRowFields(fields, ['password'], reader, { onLocked });
      expect(onLocked).toHaveBeenCalledTimes(1);
      expect(fields['password']).toBeUndefined();
    });

    test('drops the field on wrong-passphrase decrypt failure', async () => {
      const writer = new CryptoSession({ client, iterations: ITER });
      await writer.setup('correct');
      const cipher = await writer.encryptField('secret');

      const reader = new CryptoSession({ client, iterations: ITER });
      await reader.unlock('wrong');
      const fields: FieldsObject = { password: wrapField(cipher) };
      const t = vi.spyOn(i18n, 't').mockImplementation(((key: string) => `de: ${key}`) as never);
      const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
      await decryptRowFields(fields, ['password'], reader);
      expect(fields['password']).toBeUndefined();
      expect(dispatch).toHaveBeenCalledWith('toast', {
        type: 'error',
        message: expect.stringMatching(/^de: Wrong sync passphrase/),
      });

      // i18next answers '' until it is set up, whatever the default.
      t.mockReturnValue('' as never);
      await decryptRowFields({ password: wrapField(cipher) }, ['password'], reader);
      expect(dispatch).toHaveBeenLastCalledWith('toast', {
        type: 'error',
        message: expect.stringMatching(/^Wrong sync passphrase/),
      });
      dispatch.mockRestore();
      t.mockRestore();
    });

    test('wrong-passphrase decrypt asks for a new passphrase and retries the field', async () => {
      const writer = new CryptoSession({ client, iterations: ITER });
      await writer.setup('correct');
      const cipher = await writer.encryptField('secret');
      const userCipher = await writer.encryptField('alice');

      // Reader is unlocked with a stale/wrong passphrase — the state a device
      // lands in when a mistyped passphrase was accepted and keychained.
      const reader = new CryptoSession({ client, iterations: ITER });
      await reader.unlock('wrong');
      const onWrongPassphrase = vi.fn(async () => {
        reader.lock();
        await reader.unlock('correct');
      });
      const fields: FieldsObject = {
        password: wrapField(cipher),
        username: wrapField(userCipher),
      };
      await decryptRowFields(fields, ['password', 'username'], reader, { onWrongPassphrase });

      // One recovery attempt, both fields recovered — no data dropped.
      expect(onWrongPassphrase).toHaveBeenCalledTimes(1);
      expect((fields['password'] as { v: unknown }).v).toBe('secret');
      expect((fields['username'] as { v: unknown }).v).toBe('alice');
    });

    test('onWrongPassphrase runs at most once and the field drops if it fails', async () => {
      const writer = new CryptoSession({ client, iterations: ITER });
      await writer.setup('correct');
      const cipher = await writer.encryptField('secret');
      const userCipher = await writer.encryptField('alice');

      const reader = new CryptoSession({ client, iterations: ITER });
      await reader.unlock('wrong');
      const onWrongPassphrase = vi.fn(async () => {
        throw new Error('user cancelled');
      });
      const fields: FieldsObject = {
        password: wrapField(cipher),
        username: wrapField(userCipher),
      };
      await decryptRowFields(fields, ['password', 'username'], reader, { onWrongPassphrase });

      expect(onWrongPassphrase).toHaveBeenCalledTimes(1);
      expect(fields['password']).toBeUndefined();
      expect(fields['username']).toBeUndefined();
    });

    test('leaves plaintext envelopes untouched (no cipher detected)', async () => {
      await session.setup('pw');
      const fields: FieldsObject = {
        password: wrapField('not-encrypted-but-we-asked'),
      };
      await decryptRowFields(fields, ['password'], session);
      // Not a cipher envelope → middleware leaves it alone.
      expect((fields['password'] as { v: unknown }).v).toBe('not-encrypted-but-we-asked');
    });

    test('no-op when encryptedFields is undefined or empty', async () => {
      await session.setup('pw');
      const cipher: CipherEnvelope = { c: 'x', i: 'y', s: 'salt-1', alg: 'rot13', h: 'z' };
      const fields: FieldsObject = { password: wrapField(cipher) };
      await decryptRowFields(fields, undefined, session);
      expect(fields['password']).toBeDefined();
    });
  });

  describe('captureCipherTexts / cipherTextsChanged / collectDecryptSuccess', () => {
    test('captureCipherTexts returns each cipher field by name', async () => {
      await session.setup('pw');
      const userCipher = await session.encryptField('alice');
      const passCipher = await session.encryptField('hunter2');
      const fields: FieldsObject = {
        username: wrapField(userCipher),
        password: wrapField(passCipher),
        name: wrapField('Public'),
      };
      const out = captureCipherTexts(fields, ['username', 'password']);
      expect(out['username']).toBe(userCipher.c);
      expect(out['password']).toBe(passCipher.c);
      expect(out['name']).toBeUndefined();
    });

    test('cipherTextsChanged: undefined lastSeen counts as changed (fresh device)', () => {
      expect(cipherTextsChanged({ password: 'abc' }, undefined)).toBe(true);
    });

    test('cipherTextsChanged: same ciphers → false (skip prompt path)', () => {
      expect(
        cipherTextsChanged({ username: 'a', password: 'b' }, { username: 'a', password: 'b' }),
      ).toBe(false);
    });

    test('cipherTextsChanged: differing cipher → true (rotation path)', () => {
      expect(cipherTextsChanged({ password: 'new' }, { password: 'old' })).toBe(true);
    });

    test('cipherTextsChanged: new field not in lastSeen → true', () => {
      expect(cipherTextsChanged({ username: 'a', password: 'b' }, { username: 'a' })).toBe(true);
    });

    test('collectDecryptSuccess records only fields whose decrypt succeeded', async () => {
      const writer = new CryptoSession({ client, iterations: ITER });
      await writer.setup('pw');
      const userCipher = await writer.encryptField('alice');
      const passCipher = await writer.encryptField('hunter2');
      const before = { username: userCipher.c, password: passCipher.c };

      // Reader will succeed on user, "fail" on password by deleting before decrypt.
      const reader = new CryptoSession({ client, iterations: ITER });
      await reader.unlock('pw');
      const fields: FieldsObject = {
        username: wrapField(userCipher),
        password: wrapField(passCipher),
      };
      await decryptRowFields(fields, ['username'], reader); // only decrypt username
      // Pretend the password decrypt failed by removing it.
      delete fields['password'];

      const out = collectDecryptSuccess(fields, before);
      expect(out['username']).toBe(userCipher.c);
      expect(out['password']).toBeUndefined();
    });
  });

  // A pull lays a queued change over the pulled row (#7670), and the apply
  // path then decrypts that row in place. The queued cipher must stay a
  // cipher, or the next push sends the plaintext.
  describe('a pulled row with a newer queued encrypted field', () => {
    test('decrypting the pulled row leaves the queued cipher to push', async () => {
      await session.setup('pw');
      const cipherOf = async (password: string) => {
        const packed: Record<string, unknown> = { password };
        await encryptPackedFields(packed, ['password'], session);
        return packed['password'];
      };
      const row = (password: unknown, t: Hlc): ReplicaRow => ({
        user_id: 'u1',
        kind: 'opds_catalog',
        replica_id: 'c1',
        fields_jsonb: { password: { v: password, t, s: 'dev' } },
        manifest_jsonb: null,
        deleted_at_ts: null,
        reincarnation: null,
        updated_at_ts: t,
        schema_version: 1,
      });
      const older = row(await cipherOf('old'), '00000000001-00000000-dev' as Hlc);
      const push = vi.fn(async (rows: ReplicaRow[]) => rows);
      const manager = new ReplicaSyncManager({
        hlc: new HlcGenerator('dev', () => 0),
        client: { push, pull: vi.fn(async () => [older]), pullBatch: vi.fn(async () => []) },
        cursorStore: { get: () => null, set: () => {} },
      });
      manager.markDirty(row(await cipherOf('hunter2'), '00000000002-00000000-dev' as Hlc));

      const [pulled] = await manager.pull('opds_catalog');
      await decryptRowFields(pulled!.fields_jsonb, ['password'], session);
      expect(pulled!.fields_jsonb['password']!.v).toBe('hunter2');
      await manager.flush();

      expect(isCipherEnvelope(push.mock.calls[0]![0][0]!.fields_jsonb['password']!.v)).toBe(true);
    });
  });
});
