// HTTP client for a BookOrbit server's audiobook API.
//
// Mirrors the platform fetch-selector idiom the OPDS and ABS clients use
// (window.fetch on web, the Tauri HTTP plugin on native, self-signed certs
// accepted, webview Origin suppressed — see #5698/#5765) rather than owning a
// second copy of it.
//
// Note what this client canNOT do: hand a URL to a media element. BookOrbit
// serves its audio with `Cross-Origin-Resource-Policy: same-origin` and no
// CORS headers, so the browser refuses to load it cross-origin whatever
// credentials are attached — which is why `fetchAsset` exists and both the
// player and read-along narration play BookOrbit audio from blobs.
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { withOriginSuppressed } from '@/app/opds/utils/opdsReq';
import { isTauriAppPlatform } from '@/services/environment';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { runWithConcurrency } from '@/utils/concurrency';
import { tlsFetch } from '@/utils/tls';
import { isUnauthorizedDownload, tauriDownload, type ProgressHandler } from '@/utils/transfer';
import type { BookOrbitSettings } from '@/types/settings';
import { isSupportedManifest } from './manifest';
import type { BookOrbitManifest } from './manifest';

/** Body of `PUT /api/v1/audiobooks/:id/playback-state`, validated server-side. */
export interface BookOrbitPlaybackStateWrite {
  assetId: string;
  positionMs: number;
  /** ISO-8601, strict. */
  capturedAt: string;
  /** Idempotency key; a retried write must reuse it. */
  operationId: string;
  /** Revision this write is based on — the server rejects a stale one. */
  baseRevision: number;
  /** Ties the position to a manifest, so it cannot outlive the book's files. */
  manifestRevision: string;
}

export interface BookOrbitPlaybackState {
  assetId?: string;
  positionMs?: number;
  revision?: number;
  updatedAt?: string;
}

export interface BookOrbitLibrary {
  id: number;
  name: string;
}

export interface BookOrbitBookFileRef {
  id: number;
  format: string | null;
  role: string;
  sizeBytes?: number | null;
  // Not in the library listing: filled in from the KOReader catalog manifest.
  fileHash?: string | null;
}

export type BookOrbitReadStatus =
  | 'unread'
  | 'want_to_read'
  | 'reading'
  | 'on_hold'
  | 'rereading'
  | 'read'
  | 'skimmed'
  | 'abandoned';

export interface BookOrbitUserBookStatus {
  status: BookOrbitReadStatus;
  updatedAt?: string;
}

export interface BookOrbitBookCard {
  id: number;
  libraryId?: number;
  title: string | null;
  authors?: string[];
  seriesName?: string | null;
  seriesIndex?: number | string | null;
  files?: BookOrbitBookFileRef[];
  language?: string | null;
  genres?: string[];
  tags?: string[];
  readingProgress?: number | null;
  readStatus?: BookOrbitUserBookStatus | null;
  hasCover?: boolean;
}

export interface BookOrbitBooksPage {
  items: BookOrbitBookCard[];
  total: number;
  page: number;
  size: number;
}

const MAX_LIBRARY_PAGES = 500;
const HASH_CONCURRENCY = 6;

/**
 * The server this client talks to. Deliberately the settings row the KOReader
 * sync integration already fills in (`settings.bookorbit`) rather than a new
 * server type: the user configures one BookOrbit, and audiobook streaming
 * should not ask them to enter the same host and credentials twice.
 */
export type BookOrbitTarget = Pick<
  BookOrbitSettings,
  'serverUrl' | 'username' | 'password' | 'apiKey' | 'customHeaders'
> & {
  /** Short-lived bearer token, cached between requests by the caller. */
  accessToken?: string;
  /** Resolved from the settings row by the caller (see `allowsSelfSignedCert`). */
  allowSelfSignedCert: boolean;
};

/** Raised when the server speaks a manifest schema this build does not know. */
export class UnsupportedManifestError extends Error {
  constructor(schema: unknown, version: unknown) {
    super(`unsupported BookOrbit manifest: ${String(schema)} v${String(version)}`);
    this.name = 'UnsupportedManifestError';
  }
}

export class BookOrbitAuthError extends Error {
  constructor() {
    super('BookOrbit authentication failed');
    this.name = 'BookOrbitAuthError';
  }
}

type TokenPatch = { accessToken: string };

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

const boFetch = (
  url: string,
  init: RequestOptions,
  allowSelfSignedCert: boolean,
): Promise<Response> => {
  const doFetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
  return tlsFetch(
    doFetch,
    url,
    {
      method: init.method ?? 'GET',
      headers: withOriginSuppressed(init.headers ?? {}),
      body: init.body,
      signal: init.signal,
    },
    allowSelfSignedCert,
  );
};

export class BookOrbitClient {
  #server: BookOrbitTarget;
  #base: string;
  #onTokensUpdated: (patch: TokenPatch) => void;
  #loginInFlight: Promise<void> | null = null;

  constructor(server: BookOrbitTarget, callbacks: { onTokensUpdated: (p: TokenPatch) => void }) {
    // An API key is the bearer itself (BookOrbit 3.8+), so it needs no login.
    this.#server = { ...server, accessToken: server.apiKey || server.accessToken };
    this.#base = server.serverUrl.replace(/\/+$/, '');
    this.#onTokensUpdated = callbacks.onTokensUpdated;
  }

  get server(): BookOrbitTarget {
    return this.#server;
  }

  /** Base URL the API and assets live under, a subpath included. */
  get serverUrl(): string {
    return this.#base;
  }

  /** The cached bearer, empty until the first login. */
  /** Whether this server accepts a self-signed certificate. */
  get allowSelfSignedCert(): boolean {
    return this.#server.allowSelfSignedCert;
  }

  get accessToken(): string {
    return this.#server.accessToken ?? '';
  }

  /** Headers the server's reverse proxy may require (Cloudflare Access and the like). */
  get customHeaders(): Record<string, string> {
    return normalizeCustomHeaders(this.#server.customHeaders);
  }

  /**
   * Mint a fresh access token.
   *
   * Asset bytes are fetched by the media proxy, not by this client, so a token
   * expiring mid-track produces no 401 here to trigger the usual re-login: the
   * caller has to ask.
   */
  refreshAccessToken(): Promise<void> {
    // An API key does not expire on a timer; it stays the bearer.
    if (this.#server.apiKey) return Promise.resolve();
    return this.#login();
  }

  #fetch(path: string, init: RequestOptions = {}): Promise<Response> {
    return boFetch(
      `${this.#base}${path}`,
      {
        ...init,
        headers: {
          Accept: 'application/json',
          ...normalizeCustomHeaders(this.#server.customHeaders),
          ...(this.#server.accessToken
            ? { Authorization: `Bearer ${this.#server.accessToken}` }
            : {}),
          ...init.headers,
        },
      },
      this.#server.allowSelfSignedCert,
    );
  }

  /**
   * One request, retried once after re-authenticating on 401.
   *
   * BookOrbit's access token expires after 15 minutes, so a long listening
   * session WILL hit this; it is the normal path, not an error path.
   */
  async #request<T>(path: string, init: RequestOptions = {}): Promise<T> {
    let res = await this.#fetch(path, init);
    if (res.status === 401) {
      await this.#login();
      res = await this.#fetch(path, init);
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new BookOrbitAuthError();
      throw new Error(`BookOrbit ${init.method ?? 'GET'} ${path} failed: ${res.status}`);
    }
    return (await res.json()) as T;
  }

  /** Deduped: three tracks expiring together must not trigger three logins. */
  #login(): Promise<void> {
    if (this.#loginInFlight) return this.#loginInFlight;
    this.#loginInFlight = this.#doLogin().finally(() => {
      this.#loginInFlight = null;
    });
    return this.#loginInFlight;
  }

  async #doLogin(): Promise<void> {
    const { username, password, apiKey } = this.#server;
    // A refused API key is revoked, expired or sent to a server before 3.8:
    // signing in again cannot fix that.
    if (apiKey || (!username && !password)) throw new BookOrbitAuthError();

    const res = await boFetch(
      `${this.#base}/api/v1/auth/login`,
      {
        method: 'POST',
        headers: {
          ...this.customHeaders,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ username, password }),
      },
      this.#server.allowSelfSignedCert,
    );
    if (!res.ok) throw new BookOrbitAuthError();

    const { accessToken } = (await res.json()) as { accessToken?: string };
    if (!accessToken) throw new BookOrbitAuthError();

    this.#server.accessToken = accessToken;
    // The store owns the durable copy: a token refreshed here has to reach the
    // next session, and any other client reading the row.
    this.#onTokensUpdated({ accessToken });
  }

  /** Throws when the credentials are refused. False when the answer isn't BookOrbit's. */
  async checkAuth(): Promise<boolean> {
    const user = await this.#request<{ username?: string } | null>('/api/v1/auth/me');
    return !!user?.username;
  }

  async getManifest(bookId: number): Promise<BookOrbitManifest> {
    const manifest = await this.#request<unknown>(`/api/v1/audiobooks/${bookId}/manifest`);
    if (!isSupportedManifest(manifest)) {
      const m = manifest as { schema?: unknown; schemaVersion?: unknown } | null;
      throw new UnsupportedManifestError(m?.schema, m?.schemaVersion);
    }
    return manifest;
  }

  getPlaybackState(bookId: number): Promise<BookOrbitPlaybackState> {
    return this.#request<BookOrbitPlaybackState>(`/api/v1/audiobooks/${bookId}/playback-state`);
  }

  putPlaybackState(bookId: number, state: BookOrbitPlaybackStateWrite): Promise<unknown> {
    return this.#request(`/api/v1/audiobooks/${bookId}/playback-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
  }

  /**
   * An asset's bytes, fetched through the platform client.
   *
   * Must not be a browser `fetch` from page context: BookOrbit sends
   * `Cross-Origin-Resource-Policy: same-origin` on this route, so a webview
   * refuses it cross-origin. The Tauri HTTP client is not bound by that.
   */
  async getLibraries(): Promise<BookOrbitLibrary[]> {
    const raw = await this.#request<unknown>('/api/v1/libraries');
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
        ? (raw as { items: unknown[] }).items
        : raw &&
            typeof raw === 'object' &&
            Array.isArray((raw as { libraries?: unknown }).libraries)
          ? (raw as { libraries: unknown[] }).libraries
          : null;
    if (!list) throw new Error('Unexpected response shape from BookOrbit /api/v1/libraries');
    return list.filter(
      (item): item is BookOrbitLibrary =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as BookOrbitLibrary).id === 'number' &&
        Number.isSafeInteger((item as BookOrbitLibrary).id) &&
        (item as BookOrbitLibrary).id > 0 &&
        typeof (item as BookOrbitLibrary).name === 'string',
    );
  }

  async getLibraryBooks(libraryId: number, pageSize = 100): Promise<BookOrbitBookCard[]> {
    const size = Math.max(1, Math.min(200, Math.floor(pageSize)));
    const byId = new Map<number, BookOrbitBookCard>();
    let page = 0;
    let total = Infinity;

    while (page < MAX_LIBRARY_PAGES && byId.size < total) {
      const res = await this.#request<Partial<BookOrbitBooksPage>>(
        `/api/v1/libraries/${libraryId}/books`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Only a nested `pagination` pages: the server drops unknown keys and
          // answers page 0 of 50 to anything else.
          body: JSON.stringify({ pagination: { page, size } }),
        },
      );
      if (!res || !Array.isArray(res.items)) {
        throw new Error(`Unexpected response from BookOrbit /api/v1/libraries/${libraryId}/books`);
      }
      if (typeof res.total === 'number' && Number.isFinite(res.total) && res.total >= 0) {
        total = res.total;
      }
      if (res.items.length === 0) {
        if (Number.isFinite(total) && byId.size < total) {
          throw new Error(
            `BookOrbit library ${libraryId} returned empty page ${page} (${byId.size}/${total})`,
          );
        }
        break;
      }

      const prevCount = byId.size;
      for (const item of res.items) {
        if (typeof item?.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0) {
          byId.set(item.id, item);
        }
      }
      if (byId.size === prevCount) {
        throw new Error(`BookOrbit library ${libraryId} pagination stalled on page ${page}`);
      }
      const effectiveSize =
        typeof res.size === 'number' && res.size > 0 ? Math.min(size, res.size) : size;
      if (!Number.isFinite(total) && res.items.length < effectiveSize) break;
      page += 1;
    }
    if (page >= MAX_LIBRARY_PAGES && byId.size < total) {
      throw new Error(`BookOrbit library ${libraryId} exceeded ${MAX_LIBRARY_PAGES} pages`);
    }

    return Array.from(byId.values());
  }

  setReadStatus(bookId: number, status: BookOrbitReadStatus): Promise<BookOrbitUserBookStatus> {
    return this.#request<BookOrbitUserBookStatus>(`/api/v1/books/${bookId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  }

  /**
   * File id -> the file's partial MD5, for the files of these books. The
   * listing leaves the hash out and only BookOrbit 3 has it here, so prefer
   * the KOReader catalog, which reads them all at once, when its login is set.
   */
  async getFileHashes(bookIds: number[]): Promise<Map<number, string>> {
    const hashes = new Map<number, string>();
    const outcomes = await runWithConcurrency(bookIds, HASH_CONCURRENCY, (id) =>
      this.#request<{ files?: BookOrbitBookFileRef[] }>(`/api/v1/books/${id}`),
    );
    for (const outcome of outcomes) {
      if ('error' in outcome) throw outcome.error;
      for (const { id, fileHash } of outcome.result.files ?? []) {
        if (fileHash) hashes.set(id, fileHash);
      }
    }
    return hashes;
  }

  fetchCover(bookId: number): Promise<Response> {
    return this.fetchAsset(`/api/v1/books/${bookId}/cover`, { Accept: 'image/*' });
  }

  fetchBookFile(fileId: number): Promise<Response> {
    return this.fetchAsset(`/api/v1/books/files/${fileId}/download`, {
      Accept: 'application/octet-stream, */*',
    });
  }

  async fetchAsset(
    contentPath: string,
    headers?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const init: RequestOptions = { headers, signal };
    let res = await this.#fetch(contentPath, init);
    if (res.status === 401) {
      await this.#login();
      res = await this.#fetch(contentPath, init);
    }
    return res;
  }

  /** An asset's bytes into a file, for a player that can't stream them (apps only). */
  async downloadAsset(
    contentPath: string,
    path: string,
    onProgress: ProgressHandler,
    signal: AbortSignal,
  ): Promise<Record<string, string>> {
    const download = () =>
      tauriDownload(
        `${this.#base}${contentPath}`,
        path,
        onProgress,
        { ...this.customHeaders, Authorization: `Bearer ${this.accessToken}` },
        undefined,
        // One request: a slow download outlasts the token, which lasts 15 minutes.
        true,
        this.allowSelfSignedCert,
        signal,
      );
    try {
      return await download();
    } catch (error) {
      if (!isUnauthorizedDownload(error)) throw error;
      await this.refreshAccessToken();
      return await download();
    }
  }
}
