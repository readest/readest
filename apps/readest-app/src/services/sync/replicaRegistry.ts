import type { ReplicaRow } from '@/types/replica';
import type { BaseDir, FileSystem } from '@/types/system';

export interface BinaryCapability<T> {
  localBaseDir: BaseDir;
  /**
   * When true, pulled rows land as `unavailable` placeholders and the
   * binaries are fetched only when the user asks for them (via
   * `queueReplicaBinaryDownload`), instead of on every device.
   */
  downloadOnDemand?: boolean;
  enumerateFiles(replica: T): { logical: string; lfp: string; byteSize: number }[];
}

export interface LifecycleHooks<T> {
  postDownload?(replica: T, fs: FileSystem): Promise<void>;
  validateOnLoad?(replica: T, fs: FileSystem): Promise<{ unavailable?: boolean }>;
}

export interface ReplicaAdapter<T = unknown> {
  kind: string;
  schemaVersion: number;
  pack(replica: T): Record<string, unknown>;
  unpack(fields: Record<string, unknown>): T;
  computeId(input: T): Promise<string>;
  /**
   * Build a local placeholder record from a pulled replica row. Used by
   * the generic pull orchestrator to dispatch row → record translation
   * without knowing the kind. Returns null when the row's fields are
   * malformed (missing required fields). The bundleDir is the freshly-
   * created (or reused) on-disk directory the binaries will land in.
   */
  unpackRow(row: ReplicaRow, bundleDir: string): T | null;
  /**
   * Display label for the orchestrator's transfer-queue title. Defaults
   * to the record's `name` field when unset; adapters override only if
   * they want a different surface label.
   */
  getDisplayName?(record: T): string;
  binary?: BinaryCapability<T>;
  lifecycle?: LifecycleHooks<T>;
  /**
   * Field names whose values are encrypted before push and decrypted
   * after pull. The publish/pull middleware handles the crypto round
   * trip via the active CryptoSession; pack/unpack always see plain
   * values. Absent or empty means the kind has no encrypted fields.
   *
   * Encryption is best-effort: if the session isn't unlocked, encrypted
   * fields are dropped from the push (the row syncs without them) and
   * decrypt failure on pull is logged + the field is omitted from the
   * unpacked record so local plaintext copies are preserved.
   */
  encryptedFields?: readonly string[];
  /**
   * The field with the address the encrypted fields are sent to, for records
   * whose address can change. Fields merge one by one, so a secret a device
   * can't send stays on the server next to a new address; see
   * `dropSecretsOfOtherAddress`.
   */
  secretsAddress?: string;
}

const registry = new Map<string, ReplicaAdapter<unknown>>();

export const registerReplicaAdapter = <T>(adapter: ReplicaAdapter<T>): void => {
  if (registry.has(adapter.kind)) {
    throw new Error(`Replica adapter for kind="${adapter.kind}" is already registered`);
  }
  registry.set(adapter.kind, adapter as ReplicaAdapter<unknown>);
};

export const getReplicaAdapter = <T = unknown>(kind: string): ReplicaAdapter<T> | undefined =>
  registry.get(kind) as ReplicaAdapter<T> | undefined;

export const listReplicaAdapters = (): ReplicaAdapter<unknown>[] => Array.from(registry.values());

export const clearReplicaAdapters = (): void => {
  registry.clear();
};
