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
import { tlsFetch } from '@/utils/tls';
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

export interface BookOrbitLibrary {
  id: number;
  name: string;
  bookCount?: number;
}

export interface BookOrbitBookFileRef {
  id: number;
  format: string | null;
  role: string;
  sizeBytes?: number | null;
  fileHash?: string | null;
  durationSeconds?: number | null;
  mediaOverlay?: { available?: boolean } | null;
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
  source?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  updatedAt?: string;
}

export interface BookOrbitBookCard {
  id: number;
  libraryId?: number;
  status?: string;
  title: string | null;
  authors?: string[];
  seriesName?: string | null;
  seriesIndex?: number | string | null;
  files?: BookOrbitBookFileRef[];
  language?: string | null;
  genres?: string[];
  readingProgress?: number | null;
  readStatus?: BookOrbitUserBookStatus | null;
  addedAt?: string;
  updatedAt?: string | null;
  coverVersion?: string | null;
  hasCover?: boolean;
  subtitle?: string | null;
  publisher?: string | null;
  pageCount?: number | null;
  isbn13?: string | null;
  narrators?: string[];
  tags?: string[];
}

export interface BookOrbitBooksPage {
  items: BookOrbitBookCard[];
  total: number;
  page: number;
  size: number;
}

const MAX_LIBRARY_PAGES = 500;

export interface BookOrbitPlaybackState {
  assetId?: string;
  positionMs?: number;
  revision?: number;
  updatedAt?: string;
}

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
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const awaitWithAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
};

const boFetchManaged = async (
  url: string,
  init: RequestOptions,
  allowSelfSignedCert: boolean,
): Promise<{ res: Response; cleanup: () => void; resetTimeout: () => void }> => {
  const doFetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
  const controller = new AbortController();
  const timeoutMs = init.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  let cleanedUp = false;
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => controller.abort(), timeoutMs);
  const resetTimeout = () => {
    if (cleanedUp || controller.signal.aborted) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), timeoutMs);
  };
  const onParentAbort = () => controller.abort();
  if (init.signal) {
    if (init.signal.aborted) controller.abort();
    else init.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const cleanup = () => {
    cleanedUp = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    init.signal?.removeEventListener('abort', onParentAbort);
  };
  try {
    const res = await tlsFetch(
      doFetch,
      url,
      {
        method: init.method ?? 'GET',
        headers: withOriginSuppressed(init.headers ?? {}),
        body: init.body,
        redirect: 'error',
        signal: controller.signal,
      },
      allowSelfSignedCert,
    );
    return { res, cleanup, resetTimeout };
  } catch (err) {
    cleanup();
    throw err;
  }
};

export class BookOrbitClient {
  #server: BookOrbitTarget;
  #base: string;
  #onTokensUpdated: (patch: TokenPatch) => void;
  #loginInFlight: Promise<void> | null = null;

  constructor(server: BookOrbitTarget, callbacks: { onTokensUpdated: (p: TokenPatch) => void }) {
    // An API key is the bearer itself (BookOrbit 3.8+), so it needs no login.
    this.#server = { ...server, accessToken: server.apiKey || server.accessToken };
    const rawBase = server.serverUrl.replace(/\/+$/, '');
    try {
      const parsed = new URL(rawBase);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        this.#base = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
      } else {
        this.#base = rawBase;
      }
    } catch {
      this.#base = rawBase;
    }
    this.#onTokensUpdated = callbacks.onTokensUpdated;
  }

  get server(): BookOrbitTarget {
    return this.#server;
  }

  /** Origin the assets live on, for the media proxy's allowlist. */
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

  #buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const merged: Record<string, string> = {};
    const setCI = (key: string, value: string) => {
      const lower = key.toLowerCase();
      for (const existingKey of Object.keys(merged)) {
        if (existingKey.toLowerCase() === lower) {
          delete merged[existingKey];
        }
      }
      merged[key] = value;
    };
    for (const [k, v] of Object.entries(normalizeCustomHeaders(this.#server.customHeaders))) {
      if (k.toLowerCase() !== 'authorization') {
        setCI(k, v);
      }
    }
    setCI('Accept', 'application/json');
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        setCI(k, v);
      }
    }
    if (this.#server.accessToken) {
      setCI('Authorization', `Bearer ${this.#server.accessToken}`);
    }
    return merged;
  }

  #resolveEndpointUrl(path: string): string {
    if (
      !path.startsWith('/') ||
      path.startsWith('//') ||
      path.startsWith('/\\') ||
      /[\x00-\x1f\x7f]/.test(path)
    ) {
      throw new Error(`Invalid BookOrbit asset path: ${path}`);
    }
    const pathOnly = path.split(/[?#]/, 1)[0] ?? '';
    if (pathOnly.includes('\\')) {
      throw new Error(`Invalid BookOrbit asset path: ${path}`);
    }
    for (const seg of pathOnly.split('/')) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(seg);
      } catch {
        throw new Error(`Invalid BookOrbit asset path: ${path}`);
      }
      if (
        seg === '.' ||
        seg === '..' ||
        decoded === '.' ||
        decoded === '..' ||
        decoded.includes('/') ||
        decoded.includes('\\')
      ) {
        throw new Error(`Invalid BookOrbit asset path: ${path}`);
      }
    }
    let base: URL;
    let resolved: URL;
    try {
      base = new URL(this.#base);
    } catch {
      throw new Error(`Invalid BookOrbit asset URL: ${path}`);
    }
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      throw new Error(`Unsupported BookOrbit server protocol: ${base.protocol}`);
    }
    try {
      const normalizedBase = `${base.origin}${base.pathname.replace(/\/+$/, '')}`;
      resolved = new URL(`${normalizedBase}${path}`);
    } catch {
      throw new Error(`Invalid BookOrbit asset URL: ${path}`);
    }
    if (resolved.origin !== base.origin) {
      throw new Error(`Cross-origin BookOrbit asset path rejected: ${path}`);
    }
    const basePath = base.pathname.replace(/\/+$/, '');
    if (
      basePath &&
      resolved.pathname !== basePath &&
      !resolved.pathname.startsWith(`${basePath}/`)
    ) {
      throw new Error(`BookOrbit asset path escapes base path: ${path}`);
    }
    return resolved.href;
  }

  #fetchManaged(
    path: string,
    init: RequestOptions = {},
  ): Promise<{ res: Response; cleanup: () => void; resetTimeout: () => void }> {
    let resolvedHref: string;
    try {
      resolvedHref = this.#resolveEndpointUrl(path);
    } catch (err) {
      return Promise.reject(err);
    }
    return boFetchManaged(
      resolvedHref,
      {
        ...init,
        headers: this.#buildHeaders(init.headers),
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
    const tokenBefore = this.#server.accessToken;
    let attempt = await this.#fetchManaged(path, init);
    if (attempt.res.status === 401) {
      await attempt.res.body?.cancel().catch(() => {});
      attempt.cleanup();
      if (this.#server.accessToken === tokenBefore) {
        await awaitWithAbort(this.#login(), init.signal);
      } else if (init.signal?.aborted) {
        throw init.signal.reason ?? new DOMException('Aborted', 'AbortError');
      }
      attempt = await this.#fetchManaged(path, init);
    }
    try {
      if (!attempt.res.ok) {
        await attempt.res.body?.cancel().catch(() => {});
        if (attempt.res.status === 401 || attempt.res.status === 403)
          throw new BookOrbitAuthError();
        throw new Error(`BookOrbit ${init.method ?? 'GET'} ${path} failed: ${attempt.res.status}`);
      }
      try {
        return (await attempt.res.json()) as T;
      } catch {
        throw new Error(`BookOrbit ${init.method ?? 'GET'} ${path} returned invalid JSON`);
      }
    } finally {
      attempt.cleanup();
    }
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
    if (apiKey || !username || !password) throw new BookOrbitAuthError();

    const loginHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(normalizeCustomHeaders(this.#server.customHeaders))) {
      const lower = k.toLowerCase();
      if (lower !== 'content-type' && lower !== 'accept' && lower !== 'authorization') {
        loginHeaders[k] = v;
      }
    }
    loginHeaders['Content-Type'] = 'application/json';
    loginHeaders['Accept'] = 'application/json';
    const loginUrl = this.#resolveEndpointUrl('/api/v1/auth/login');
    const attempt = await boFetchManaged(
      loginUrl,
      {
        method: 'POST',
        headers: loginHeaders,
        body: JSON.stringify({ username, password }),
      },
      this.#server.allowSelfSignedCert,
    );
    let payload: { accessToken?: unknown } | null = null;
    try {
      if (!attempt.res.ok) {
        await attempt.res.body?.cancel().catch(() => {});
        throw new BookOrbitAuthError();
      }
      payload = (await attempt.res.json().catch(() => null)) as { accessToken?: unknown } | null;
    } finally {
      attempt.cleanup();
    }
    const accessToken = typeof payload?.accessToken === 'string' ? payload.accessToken.trim() : '';
    if (!accessToken) throw new BookOrbitAuthError();

    this.#server.accessToken = accessToken;
    // The store owns the durable copy: a token refreshed here has to reach the
    // next session, and any other client reading the row.
    this.#onTokensUpdated({ accessToken });
  }

  async getManifest(bookId: number): Promise<BookOrbitManifest> {
    if (!Number.isSafeInteger(bookId) || bookId <= 0) {
      throw new Error(`Invalid BookOrbit bookId: ${String(bookId)}`);
    }
    const manifest = await this.#request<unknown>(`/api/v1/audiobooks/${bookId}/manifest`);
    if (!isSupportedManifest(manifest)) {
      const m = manifest as { schema?: unknown; schemaVersion?: unknown } | null;
      throw new UnsupportedManifestError(m?.schema, m?.schemaVersion);
    }
    return manifest;
  }

  async getPlaybackState(bookId: number): Promise<BookOrbitPlaybackState> {
    if (!Number.isSafeInteger(bookId) || bookId <= 0) {
      throw new Error(`Invalid BookOrbit bookId: ${String(bookId)}`);
    }
    return this.#request<BookOrbitPlaybackState>(`/api/v1/audiobooks/${bookId}/playback-state`);
  }

  async putPlaybackState(bookId: number, state: BookOrbitPlaybackStateWrite): Promise<unknown> {
    if (!Number.isSafeInteger(bookId) || bookId <= 0) {
      throw new Error(`Invalid BookOrbit bookId: ${String(bookId)}`);
    }
    return this.#request(`/api/v1/audiobooks/${bookId}/playback-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
  }

  /** Lists the libraries visible to the authenticated BookOrbit user. */
  async getLibraries(signal?: AbortSignal): Promise<BookOrbitLibrary[]> {
    const raw = await this.#request<unknown>('/api/v1/libraries', { signal });
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
        ? (raw as { items: unknown[] }).items
        : raw &&
            typeof raw === 'object' &&
            Array.isArray((raw as { libraries?: unknown }).libraries)
          ? (raw as { libraries: unknown[] }).libraries
          : null;
    if (!list) {
      throw new Error('Unexpected response shape from BookOrbit /api/v1/libraries');
    }
    const validated: BookOrbitLibrary[] = [];
    for (const item of list) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof (item as BookOrbitLibrary).id !== 'number' ||
        !Number.isSafeInteger((item as BookOrbitLibrary).id) ||
        (item as BookOrbitLibrary).id <= 0 ||
        typeof (item as BookOrbitLibrary).name !== 'string'
      ) {
        throw new Error('Unexpected library item shape from BookOrbit /api/v1/libraries');
      }
      validated.push(item as BookOrbitLibrary);
    }
    return validated;
  }

  async getLibraryBooksPage(
    libraryId: number,
    page: number,
    size: number,
    signal?: AbortSignal,
  ): Promise<BookOrbitBooksPage> {
    if (!Number.isSafeInteger(libraryId) || libraryId <= 0) {
      throw new Error(`Invalid BookOrbit libraryId: ${String(libraryId)}`);
    }
    const res = await this.#request<Partial<BookOrbitBooksPage>>(
      `/api/v1/libraries/${libraryId}/books`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page, size }),
        signal,
      },
    );
    if (!res || typeof res !== 'object' || !Array.isArray(res.items)) {
      throw new Error(
        `Unexpected response shape from BookOrbit /api/v1/libraries/${libraryId}/books`,
      );
    }
    const items = res.items;
    const resolvedSize =
      typeof res.size === 'number' && Number.isFinite(res.size) && res.size > 0 ? res.size : size;
    const total =
      typeof res.total === 'number' && Number.isFinite(res.total) && res.total >= 0
        ? res.total
        : Number.POSITIVE_INFINITY;
    return {
      items,
      total,
      page: typeof res.page === 'number' && Number.isFinite(res.page) ? res.page : page,
      size: resolvedSize,
    };
  }

  async getLibraryBooks(
    libraryId: number,
    pageSize = 100,
    signal?: AbortSignal,
  ): Promise<BookOrbitBookCard[]> {
    const size = Number.isFinite(pageSize) ? Math.max(1, Math.min(200, Math.floor(pageSize))) : 100;
    const byId = new Map<number, BookOrbitBookCard>();
    // BookOrbit's books query endpoints use 0-based page indexing (OFFSET = page * size).
    let page = 0;
    let total = Infinity;

    while (page < MAX_LIBRARY_PAGES && byId.size < total) {
      const result = await this.getLibraryBooksPage(libraryId, page, size, signal);
      total = result.total;
      if (result.items.length === 0) break;

      const prevCount = byId.size;
      for (const item of result.items) {
        if (typeof item?.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0) {
          byId.set(item.id, item);
        }
      }
      if (byId.size === prevCount) {
        throw new Error(
          `BookOrbit library ${libraryId} pagination stalled on page ${page} without making progress`,
        );
      }
      const effectiveSize =
        Number.isFinite(result.size) && result.size > 0 ? Math.min(size, result.size) : size;
      if (!Number.isFinite(total) && result.items.length < effectiveSize) break;
      page += 1;
    }

    if (page >= MAX_LIBRARY_PAGES && byId.size < total) {
      throw new Error(
        `BookOrbit library ${libraryId} exceeded maximum page limit (${MAX_LIBRARY_PAGES})`,
      );
    }
    if (Number.isFinite(total) && byId.size < total) {
      throw new Error(
        `BookOrbit library ${libraryId} returned incomplete pagination (${byId.size}/${total})`,
      );
    }

    return Array.from(byId.values());
  }

  fetchCover(bookId: number, signal?: AbortSignal): Promise<Response> {
    if (!Number.isSafeInteger(bookId) || bookId <= 0) {
      return Promise.reject(new Error(`Invalid BookOrbit bookId: ${String(bookId)}`));
    }
    return this.fetchAsset(`/api/v1/books/${bookId}/cover`, { Accept: 'image/*' }, signal);
  }

  fetchBookFile(fileId: number, signal?: AbortSignal): Promise<Response> {
    if (!Number.isSafeInteger(fileId) || fileId <= 0) {
      return Promise.reject(new Error(`Invalid BookOrbit fileId: ${String(fileId)}`));
    }
    return this.fetchAsset(
      `/api/v1/books/files/${fileId}/download`,
      { Accept: 'application/octet-stream, */*' },
      signal,
    );
  }

  /**
   * An asset's bytes, fetched through the platform client.
   *
   * Must not be a browser `fetch` from page context: BookOrbit sends
   * `Cross-Origin-Resource-Policy: same-origin` on this route, so a webview
   * refuses it cross-origin. The Tauri HTTP client is not bound by that.
   */
  async fetchAsset(
    contentPath: string,
    headers?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const init: RequestOptions = {
      ...(headers ? { headers } : {}),
      signal,
      timeoutMs: 120_000,
    };
    const tokenBefore = this.#server.accessToken;
    let attempt = await this.#fetchManaged(contentPath, init);
    if (attempt.res.status === 401) {
      await attempt.res.body?.cancel().catch(() => {});
      attempt.cleanup();
      if (this.#server.accessToken === tokenBefore) {
        await awaitWithAbort(this.#login(), signal);
      } else if (signal?.aborted) {
        throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      }
      attempt = await this.#fetchManaged(contentPath, init);
    }
    const body = attempt.res.body;
    if (!body || typeof body.getReader !== 'function') {
      attempt.cleanup();
      return attempt.res;
    }
    attempt.resetTimeout();
    const reader = body.getReader();
    const wrappedBody = new ReadableStream<Uint8Array>({
      async pull(streamController) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            attempt.cleanup();
            streamController.close();
            return;
          }
          if (value && value.byteLength > 0) {
            attempt.resetTimeout();
          }
          streamController.enqueue(value);
        } catch (err) {
          attempt.cleanup();
          streamController.error(err);
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          attempt.cleanup();
        }
      },
    });
    return new Response(wrappedBody, {
      status: attempt.res.status,
      statusText: attempt.res.statusText,
      headers: attempt.res.headers,
    });
  }
}
