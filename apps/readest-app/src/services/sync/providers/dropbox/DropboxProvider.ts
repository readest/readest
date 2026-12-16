/**
 * Dropbox implementation of {@link FileSyncProvider}, backed by the app's own
 * App Folder (`Apps/<app name>` in the user's Dropbox, which the API sees as
 * its root). Dropbox API v2 is path-addressed like OneDrive's Graph: metadata
 * calls POST JSON to api.dropboxapi.com, bytes go to content.dropboxapi.com
 * with the arguments in the `Dropbox-API-Arg` header. Endpoint errors come back
 * as 409 with an `error_summary` such as `path/not_found/...`. 429/5xx, a 409
 * too_many_write_operations and thrown transports are retried with
 * Retry-After-aware backoff.
 */
import { stat } from '@tauri-apps/plugin-fs';
import { isTauriAppPlatform } from '@/services/environment';
import {
  FileEntry,
  FileHead,
  FileSyncError,
  FileSyncErrorCode,
  FileSyncProvider,
} from '@/services/sync/file/provider';
import { tauriDownload, tauriUpload } from '@/utils/transfer';
import type { ProgressHandler } from '@/utils/transfer';

export interface DropboxAuth {
  getAccessToken(): Promise<string>;
}
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;
export type SleepFn = (ms: number) => Promise<void>;

export const DROPBOX_API = 'https://api.dropboxapi.com/2';
const DROPBOX_CONTENT = 'https://content.dropboxapi.com/2';

const MiB = 1024 * 1024;
/** Dropbox refuses a single upload request over 150 MiB. */
const MAX_SINGLE_UPLOAD = 150 * MiB;
/** Upload-session appends must be multiples of 4 MiB, except the closing one. */
const SESSION_CHUNK = 128 * MiB;

const MAX_BACKOFF_RETRIES = 4;
const BASE_BACKOFF_MS = 500;

/** Worth retrying: rate limits, server errors and write contention, which also comes back as a 409. */
const isTransient = (status: number, reply: string): boolean =>
  status === 429 || status >= 500 || (status === 409 && /too_many_write_operations/.test(reply));

/** Readest paths are rooted at '/'; Dropbox names the app folder root "". */
export const toDropboxPath = (path: string): string => {
  const segments = path.split('/').filter(Boolean);
  return segments.length ? `/${segments.join('/')}` : '';
};

/**
 * `Dropbox-API-Arg` must be ASCII, so DEL and every non-ASCII UTF-16 unit is
 * written as a `\uXXXX` escape (book titles end up in file names).
 */
export const headerSafeJson = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

const commitInfo = (path: string) => ({ path: toDropboxPath(path), mode: 'overwrite', mute: true });

interface DropboxEntry {
  '.tag': 'file' | 'folder' | 'deleted';
  name: string;
  size?: number;
  rev?: string;
}
interface ListFolderResult {
  entries: DropboxEntry[];
  cursor: string;
  has_more: boolean;
}

class DropboxHttpError extends Error {
  constructor(
    readonly status: number,
    readonly summary: string,
    message: string,
  ) {
    super(message);
    this.name = 'DropboxHttpError';
  }
}

const isNotFound = (e: unknown): boolean =>
  e instanceof DropboxHttpError && e.status === 409 && /(^|\/)not_found\//.test(e.summary);

const mapDropboxError = (e: unknown): FileSyncError => {
  if (e instanceof FileSyncError) return e;
  if (e instanceof DropboxHttpError) {
    let code: FileSyncErrorCode = 'UNKNOWN';
    if (e.status === 401 || e.status === 403) code = 'AUTH_FAILED';
    else if (isNotFound(e)) code = 'NOT_FOUND';
    else if (e.status === 409 && /conflict/.test(e.summary)) code = 'CONFLICT';
    else if (e.status === 408 || e.status === 429 || e.status >= 500) code = 'NETWORK';
    return new FileSyncError(e.message, code, e.status);
  }
  const message = e instanceof Error ? e.message : String(e);
  const networkLike =
    e instanceof TypeError ||
    /sending request|network|connection|timed out|timeout|dns/i.test(message);
  return new FileSyncError(message, networkLike ? 'NETWORK' : 'UNKNOWN');
};

const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    throw mapDropboxError(e);
  }
};

/** Resolve null instead of throwing when Dropbox says the path is not there. */
const orNull = async <T>(fn: () => Promise<T>): Promise<T | null> => {
  try {
    return await fn();
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
};

const joinAbs = (parent: string, name: string): string =>
  parent === '/' || parent === '' ? `/${name}` : `${parent.replace(/\/+$/, '')}/${name}`;

const defaultSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class DropboxProviderImpl {
  readonly rootPath = '/';
  constructor(
    private readonly auth: DropboxAuth,
    private readonly fetchFn: FetchFn,
    private readonly sleep: SleepFn,
  ) {}

  async readText(path: string): Promise<string | null> {
    const res = await orNull(() => this.download(path));
    return res ? res.text() : null;
  }
  async readBinary(path: string): Promise<ArrayBuffer | null> {
    const res = await orNull(() => this.download(path));
    return res ? res.arrayBuffer() : null;
  }
  async head(path: string): Promise<FileHead | null> {
    const entry = await orNull(() =>
      this.rpc<DropboxEntry>('files/get_metadata', { path: toDropboxPath(path) }),
    );
    return entry ? { size: entry.size, etag: entry.rev } : null;
  }
  async list(path: string): Promise<FileEntry[]> {
    const entries: FileEntry[] = [];
    let page = await orNull(() =>
      this.rpc<ListFolderResult>('files/list_folder', { path: toDropboxPath(path), limit: 2000 }),
    );
    while (page) {
      for (const e of page.entries) {
        if (e['.tag'] === 'deleted') continue;
        const isDirectory = e['.tag'] === 'folder';
        entries.push({
          name: e.name,
          path: joinAbs(path, e.name),
          isDirectory,
          size: isDirectory ? undefined : e.size,
        });
      }
      const { cursor } = page;
      page = page.has_more
        ? await this.rpc<ListFolderResult>('files/list_folder/continue', { cursor })
        : null;
    }
    return entries;
  }
  writeText(path: string, body: string): Promise<void> {
    return this.writeBinary(path, new TextEncoder().encode(body).buffer as ArrayBuffer);
  }
  async writeBinary(path: string, body: ArrayBuffer): Promise<void> {
    if (body.byteLength <= MAX_SINGLE_UPLOAD) {
      await this.content('files/upload', commitInfo(path), body);
      return;
    }
    await this.uploadSession(path, body.byteLength, async (arg, offset, length) => {
      await this.content(
        'files/upload_session/append_v2',
        arg,
        new Uint8Array(body, offset, length),
      );
    });
  }
  /** No-op: an upload creates its missing parent folders. */
  async ensureDir(_paths: string[]): Promise<void> {}
  async deleteDir(path: string): Promise<void> {
    await orNull(() => this.rpc('files/delete_v2', { path: toDropboxPath(path) }));
  }

  // --- streaming (Tauri only) ----------------------------------------------

  /**
   * Upload straight from disk through the native transfer, so the bytes never
   * enter the JS heap. Files over the 150 MiB request limit go up as byte
   * ranges of an upload session. Resolves `false` on any failure (the engine
   * retries once).
   */
  async uploadStream(remotePath: string, localPath: string): Promise<boolean> {
    try {
      const size = (await stat(localPath)).size;
      const send = async (
        endpoint: string,
        arg: unknown,
        range?: { offset: number; length: number },
      ) => {
        await this.withNativeRetry(async () => {
          const headers = {
            Authorization: `Bearer ${await this.auth.getAccessToken()}`,
            'Content-Type': 'application/octet-stream',
            'Dropbox-API-Arg': headerSafeJson(arg),
          };
          await tauriUpload(
            `${DROPBOX_CONTENT}/${endpoint}`,
            localPath,
            'POST',
            undefined,
            headers as unknown as Map<string, string>,
            range,
          );
        });
      };
      if (size <= MAX_SINGLE_UPLOAD) {
        await send('files/upload', commitInfo(remotePath));
      } else {
        await this.uploadSession(remotePath, size, (arg, offset, length) =>
          send('files/upload_session/append_v2', arg, { offset, length }),
        );
      }
      return true;
    } catch (e) {
      console.warn('DropboxProvider.uploadStream failed', remotePath, e);
      return false;
    }
  }

  /**
   * Download straight to disk. Without a body the native transfer sends a GET,
   * which Dropbox's content endpoints accept along with byte ranges.
   */
  async downloadStream(
    remotePath: string,
    localPath: string,
    onProgress?: ProgressHandler,
  ): Promise<boolean> {
    try {
      await this.withNativeRetry(async () =>
        tauriDownload(`${DROPBOX_CONTENT}/files/download`, localPath, onProgress, {
          Authorization: `Bearer ${await this.auth.getAccessToken()}`,
          'Dropbox-API-Arg': headerSafeJson({ path: toDropboxPath(remotePath) }),
        }),
      );
      return true;
    } catch (e) {
      console.warn('DropboxProvider.downloadStream failed', remotePath, e);
      return false;
    }
  }

  // --- wire ------------------------------------------------------------------

  /** Start a session, append each chunk (closing on the last), then commit. */
  private async uploadSession(
    path: string,
    size: number,
    append: (arg: unknown, offset: number, length: number) => Promise<void>,
  ): Promise<void> {
    const start = await this.content('files/upload_session/start', { close: false });
    const { session_id } = (await start.json()) as { session_id: string };
    for (let offset = 0; offset < size; offset += SESSION_CHUNK) {
      const length = Math.min(SESSION_CHUNK, size - offset);
      await append(
        { cursor: { session_id, offset }, close: offset + length >= size },
        offset,
        length,
      );
    }
    await this.content('files/upload_session/finish', {
      cursor: { session_id, offset: size },
      commit: commitInfo(path),
    });
  }

  private download(path: string): Promise<Response> {
    return this.request(`${DROPBOX_CONTENT}/files/download`, {
      'Dropbox-API-Arg': headerSafeJson({ path: toDropboxPath(path) }),
    });
  }

  private content(endpoint: string, arg: unknown, body: BodyInit = new ArrayBuffer(0)) {
    return this.request(
      `${DROPBOX_CONTENT}/${endpoint}`,
      { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': headerSafeJson(arg) },
      body,
    );
  }

  private async rpc<T>(endpoint: string, arg: unknown): Promise<T> {
    const res = await this.request(
      `${DROPBOX_API}/${endpoint}`,
      { 'Content-Type': 'application/json' },
      JSON.stringify(arg),
    );
    return (await res.json()) as T;
  }

  /**
   * Run a native transfer, retrying the transient failures {@link request}
   * retries. The native side rejects with "request failed with status code
   * <n>: <reply>", and only the reply carries retry_after.
   */
  private async withNativeRetry(transfer: () => Promise<unknown>): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await transfer();
        return;
      } catch (e) {
        const failed = /status code (\d{3}): ([\s\S]*)/.exec(String(e));
        const reply = failed?.[2] ?? '';
        if (!failed || !isTransient(Number(failed[1]), reply) || attempt >= MAX_BACKOFF_RETRIES) {
          throw e;
        }
        const retryAfter = Number(/"retry_after":\s*(\d+)/.exec(reply)?.[1]) || 0;
        await this.sleep(retryAfter > 0 ? retryAfter * 1000 : BASE_BACKOFF_MS * 2 ** attempt);
      }
    }
  }

  /** POST with a bearer token; resolves only on 2xx, throws DropboxHttpError otherwise. */
  private async request(
    url: string,
    headers: Record<string, string>,
    body?: BodyInit,
  ): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        const token = await this.auth.getAccessToken();
        res = await this.fetchFn(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, ...headers },
          body,
        });
      } catch (e) {
        if (e instanceof FileSyncError || attempt >= MAX_BACKOFF_RETRIES) throw e;
        await this.sleep(BASE_BACKOFF_MS * 2 ** attempt);
        continue;
      }
      if (res.ok) return res;
      const text = await res.text().catch(() => '');
      let reply: { error_summary?: string; error?: { retry_after?: number } } = {};
      try {
        reply = JSON.parse(text);
      } catch {
        // 400s and some 5xx answer in plain text.
      }
      if (isTransient(res.status, reply.error_summary ?? '') && attempt < MAX_BACKOFF_RETRIES) {
        // Browsers hide Retry-After from CORS callers; the 429 body carries it too.
        const retryAfter = Number(res.headers.get('Retry-After')) || reply.error?.retry_after || 0;
        await this.sleep(retryAfter > 0 ? retryAfter * 1000 : BASE_BACKOFF_MS * 2 ** attempt);
        continue;
      }
      const summary = reply.error_summary ?? text;
      throw new DropboxHttpError(
        res.status,
        summary,
        `Dropbox ${url.split('/2/')[1]} failed: HTTP ${res.status} ${summary.slice(0, 200)}`,
      );
    }
  }
}

/**
 * Build a Dropbox {@link FileSyncProvider}. Each method maps failures to a
 * {@link FileSyncError}; the streaming pair is attached on Tauri only and keeps
 * its own swallow-to-`false` contract, as in `createOneDriveProvider`.
 */
export const createDropboxProvider = (
  auth: DropboxAuth,
  fetchFn: FetchFn,
  options: { sleep?: SleepFn } = {},
): FileSyncProvider => {
  const impl = new DropboxProviderImpl(auth, fetchFn, options.sleep ?? defaultSleep);
  const provider: FileSyncProvider = {
    rootPath: impl.rootPath,
    readText: (path) => wrap(() => impl.readText(path)),
    readBinary: (path) => wrap(() => impl.readBinary(path)),
    head: (path) => wrap(() => impl.head(path)),
    list: (path) => wrap(() => impl.list(path)),
    writeText: (path, body) => wrap(() => impl.writeText(path, body)),
    writeBinary: (path, body) => wrap(() => impl.writeBinary(path, body)),
    ensureDir: (paths) => impl.ensureDir(paths),
    deleteDir: (path) => wrap(() => impl.deleteDir(path)),
  };
  if (isTauriAppPlatform()) {
    provider.uploadStream = (remotePath, localPath) => impl.uploadStream(remotePath, localPath);
    provider.downloadStream = (remotePath, localPath, onProgress) =>
      impl.downloadStream(remotePath, localPath, onProgress);
  }
  return provider;
};
