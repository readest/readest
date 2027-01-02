import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { withOriginSuppressed } from '@/app/opds/utils/opdsReq';
import i18n from '@/i18n/i18n';
import type { GrimmorySettings } from '@/types/settings';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { eventDispatcher } from '@/utils/event';
import { stubTranslation as _ } from '@/utils/misc';
import { isLanAddress } from '@/utils/network';
import { allowsSelfSignedCert, allowsSelfSignedCertAt, tlsFetch } from '@/utils/tls';
import { tauriUpload } from '@/utils/transfer';
import { getAPIBaseUrl, isTauriAppPlatform } from '../environment';
import {
  authorizeWithProvider,
  discoverAuthEndpoint,
  loadGrimmorySession,
  replaceGrimmorySession,
  saveGrimmorySession,
  withGrimmorySessionLock,
  type GrimmorySession,
} from './grimmoryOidc';
import type {
  GrimmoryAnnotation,
  GrimmoryAnnotationCreate,
  GrimmoryAnnotationUpdate,
  GrimmoryBook,
  GrimmoryBookmark,
  GrimmoryBookmarkCreate,
  GrimmoryBookmarkUpdate,
  GrimmoryBookNote,
  GrimmoryBookNoteSave,
  GrimmoryBookNoteV2,
  GrimmoryBookNoteV2Create,
  GrimmoryBookType,
  GrimmoryLibrary,
  GrimmoryProgressUpdate,
  GrimmoryProxyPayload,
  GrimmoryPublicSettings,
  GrimmoryReadStatus,
  GrimmoryReadingSession,
  GrimmorySessionPage,
  GrimmoryTokens,
} from './types';

/** With a blank password, the account is the one signed in to with OIDC. */
export type GrimmoryConnection = Pick<
  GrimmorySettings,
  'serverUrl' | 'username' | 'password' | 'customHeaders' | 'allowSelfSignedCert'
>;

/** The account this device syncs with, or null when it isn't signed in. */
export const grimmoryConnection = (grimmory: GrimmorySettings): GrimmoryConnection | null => {
  const { oidc, customHeaders, allowSelfSignedCert } = grimmory;
  const { serverUrl, username, password } = oidc ? { ...oidc, password: '' } : grimmory;
  if (!oidc && !(serverUrl && username && password)) return null;
  return { serverUrl, username, password, customHeaders, allowSelfSignedCert };
};

/** Whether anything about the open book syncs, its progress, notes, time or status. */
export const isGrimmoryReadingSyncEnabled = (grimmory: GrimmorySettings) =>
  grimmory.enabled &&
  !!grimmoryConnection(grimmory) &&
  (grimmory.syncProgress || grimmory.syncNotes || grimmory.syncStats || grimmory.syncBookStates);

export class GrimmoryRequestError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GrimmoryRequestError';
    this.status = status;
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** A book's file: its content, or where it is on disk. */
export interface GrimmoryUpload {
  /** A file name that is safe in a header. */
  name: string;
  source: Blob | string;
}

interface RequestInit {
  method?: Method;
  headers?: Record<string, string>;
  body?: unknown;
  file?: GrimmoryUpload;
}

// Access tokens last two hours. Keep them for the life of the app, shared by
// every client for the same account, so each sync pass doesn't sign in again.
const tokens = new Map<string, string>();
const logins = new Map<string, Promise<string>>();

export const normalizeGrimmoryServerUrl = (url: string): string => url.trim().replace(/\/+$/, '');

/** Identifies the account a stored match or mapping belongs to. */
export const grimmoryAccountKey = (config: Pick<GrimmorySettings, 'serverUrl' | 'username'>) =>
  `${normalizeGrimmoryServerUrl(config.serverUrl)}|${config.username}`;

const errorMessage = async (response: Response): Promise<string> => {
  const data: unknown = await response.json().catch(() => null);
  if (data && typeof data === 'object' && 'message' in data) {
    const message = (data as { message: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return `Grimmory request failed with status ${response.status}`;
};

const toSession = (
  account: string,
  { accessToken, refreshToken, expires }: GrimmoryTokens,
): GrimmorySession => ({
  account,
  accessToken,
  refreshToken,
  expiresAt: Date.now() + expires * 1000,
});

/**
 * Client for a Grimmory server's REST API. Signs in with the account's
 * username and password, or takes up its OIDC session, and sends the bearer
 * token; a 401 signs in again once.
 */
export class GrimmoryClient {
  private config: GrimmoryConnection;
  private serverUrl: string;
  private accountKey: string;

  constructor(config: GrimmoryConnection) {
    this.config = config;
    this.serverUrl = normalizeGrimmoryServerUrl(config.serverUrl);
    this.accountKey = grimmoryAccountKey(config);
  }

  private async send(path: string, init: RequestInit, token?: string): Promise<Response> {
    const method = init.method ?? 'GET';
    const headers: Record<string, string> = {
      ...normalizeCustomHeaders(this.config.customHeaders),
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    };
    if (init.file) return this.sendFile(path, headers, init.file);
    const body = init.body === undefined ? undefined : JSON.stringify(init.body);
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    // The web build can't reach a public server directly when its CORS policy
    // leaves Readest out, so it goes through the proxy; a LAN server is out of
    // the proxy's reach and is fetched directly.
    if (isTauriAppPlatform() || isLanAddress(this.serverUrl)) {
      return await tlsFetch(
        isTauriAppPlatform() ? tauriFetch : window.fetch,
        `${this.serverUrl}${path}`,
        { method, headers: withOriginSuppressed(headers), body },
        allowsSelfSignedCert(this.config),
      );
    }
    const payload: GrimmoryProxyPayload = {
      serverUrl: this.serverUrl,
      path,
      method,
      headers,
      body,
    };
    return await fetch(`${getAPIBaseUrl()}/grimmory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  /**
   * The web app sends a file straight to the server, which takes one from any site unless
   * it was set up otherwise. Its proxy is no way for whole books.
   */
  private async sendFile(
    path: string,
    headers: Record<string, string>,
    { name, source }: GrimmoryUpload,
  ): Promise<Response> {
    const url = `${this.serverUrl}${path}`;
    if (typeof source !== 'string') {
      const body = new FormData();
      body.append('file', source, name);
      return await fetch(url, { method: 'POST', headers, body });
    }
    const boundary = `readest-${crypto.randomUUID()}`;
    const head = [
      `--${boundary}`,
      `Content-Disposition: form-data; name="file"; filename="${name}"`,
      'Content-Type: application/octet-stream',
      '\r\n',
    ].join('\r\n');
    try {
      await tauriUpload(
        url,
        source,
        'POST',
        undefined,
        { ...headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
        undefined,
        {
          head,
          tail: `\r\n--${boundary}--\r\n`,
          skipSslVerification: allowsSelfSignedCert(this.config),
        },
      );
      return new Response(null, { status: 204 });
    } catch (error) {
      const [, status, body] = String(error).match(/status code (\d+): ([\s\S]*)/) ?? [];
      if (!status) throw error;
      return new Response(body, { status: Number(status) });
    }
  }

  /** `refused` is the access token the server no longer takes, if that is why. */
  private async login(refused?: string): Promise<string> {
    const inFlight = logins.get(this.accountKey);
    if (inFlight) return inFlight;
    const login = (async () => {
      if (!this.config.password) {
        const token = await withGrimmorySessionLock(() => this.resumeSession(refused));
        tokens.set(this.accountKey, token);
        return token;
      }
      const response = await this.send('/api/v1/auth/login', {
        method: 'POST',
        body: { username: this.config.username, password: this.config.password },
      });
      if (!response.ok) {
        throw new GrimmoryRequestError(response.status, await errorMessage(response));
      }
      // A wrong Server URL can land on a page that answers 200 with HTML.
      const data: unknown = await response.json().catch(() => null);
      const token =
        data && typeof data === 'object' && 'accessToken' in data
          ? (data as { accessToken: unknown }).accessToken
          : null;
      if (typeof token !== 'string' || !token) {
        throw new GrimmoryRequestError(0, _('Not a Grimmory server. Check the Server URL.'));
      }
      tokens.set(this.accountKey, token);
      return token;
    })().finally(() => logins.delete(this.accountKey));
    logins.set(this.accountKey, login);
    return login;
  }

  private async resumeSession(refused?: string): Promise<string> {
    const session = await loadGrimmorySession(this.accountKey);
    if (!session) throw new GrimmoryRequestError(401, _('Sign-in expired'));
    // Not the refused one when another window has renewed the session.
    if (session.accessToken !== refused && Date.now() < session.expiresAt) {
      return session.accessToken;
    }
    const response = await this.send('/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken: session.refreshToken },
    });
    if (response.status === 401) {
      // It ran out, or signing out of Grimmory's website ended it. It never
      // works again, and trying it counts towards the server's rate limit.
      await replaceGrimmorySession(session, null);
      const expired = _('Your Grimmory sign-in has expired. Sign in again in Settings.');
      eventDispatcher.dispatch('toast', { message: i18n.t(expired) || expired, type: 'error' });
      throw new GrimmoryRequestError(401, _('Sign-in expired'));
    }
    if (!response.ok) {
      throw new GrimmoryRequestError(response.status, await errorMessage(response));
    }
    const renewed = toSession(session.account, (await response.json()) as GrimmoryTokens);
    await replaceGrimmorySession(session, renewed);
    return renewed.accessToken;
  }

  /** JSON from an endpoint that needs no session, or that `token` is sent to. */
  private async request<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
    const response = await this.send(path, init, token);
    if (!response.ok) {
      throw new GrimmoryRequestError(response.status, await errorMessage(response));
    }
    return (await response.json().catch(() => null)) as T;
  }

  /**
   * Signs in at the server's OIDC provider, in the browser, and keeps the
   * session in the keychain. Resolves with the account's username.
   */
  async signInWithOidc(): Promise<string> {
    const settings = await this.request<GrimmoryPublicSettings | null>('/api/v1/public-settings');
    if (typeof settings?.oidcEnabled !== 'boolean') {
      throw new GrimmoryRequestError(0, _('Not a Grimmory server. Check the Server URL.'));
    }
    const provider = settings.oidcProviderDetails;
    if (!settings.oidcEnabled || !provider) {
      throw new Error(_('OIDC is turned off on this Grimmory server.'));
    }
    const discoveryUrl = `${normalizeGrimmoryServerUrl(provider.issuerUri)}/.well-known/openid-configuration`;
    const authEndpoint = await discoverAuthEndpoint(
      discoveryUrl,
      allowsSelfSignedCertAt({ ...this.config, url: this.serverUrl }, discoveryUrl),
    );
    // Last, as the server forgets it after five minutes.
    const { state } = await this.request<{ state: string }>('/api/v1/auth/oidc/state');
    const issued = await this.request<GrimmoryTokens>('/api/v1/auth/oidc/callback', {
      method: 'POST',
      body: await authorizeWithProvider(provider, authEndpoint, state),
    });
    const { username } = await this.request<{ username: string }>(
      '/api/v1/users/me',
      {},
      issued.accessToken,
    );
    const account = grimmoryAccountKey({ serverUrl: this.serverUrl, username });
    await saveGrimmorySession(toSession(account, issued));
    tokens.set(account, issued.accessToken);
    return username;
  }

  private async authorized(path: string, init: RequestInit = {}): Promise<Response> {
    let token = tokens.get(this.accountKey) ?? (await this.login());
    let response = await this.send(path, init, token);
    if (response.status === 401) {
      tokens.delete(this.accountKey);
      token = await this.login(token);
      response = await this.send(path, init, token);
    }
    return response;
  }

  private async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.authorized(path, init);
    if (!response.ok) {
      throw new GrimmoryRequestError(response.status, await errorMessage(response));
    }
    return (await response.json()) as T;
  }

  private async call(path: string, init: RequestInit, allowNotFound = false): Promise<void> {
    const response = await this.authorized(path, init);
    if (response.ok || (allowNotFound && response.status === 404)) return;
    throw new GrimmoryRequestError(response.status, await errorMessage(response));
  }

  private connectionFailure(error: unknown) {
    if (error instanceof GrimmoryRequestError && error.status === 401) {
      return {
        success: false,
        message: this.config.password ? _('Invalid credentials.') : _('Sign-in expired'),
      };
    }
    return { success: false, message: (error as Error).message || _('Connection error.') };
  }

  async connect(): Promise<{ success: boolean; message?: string }> {
    try {
      tokens.delete(this.accountKey);
      await this.login();
      await this.json<{ current?: string }>('/api/v1/version');
      return { success: true };
    } catch (error) {
      return this.connectionFailure(error);
    }
  }

  /** Reuses the session, unlike {@link connect}: a sync may be using that token. */
  async checkConnection(): Promise<{ success: boolean; message?: string }> {
    try {
      await this.json<{ current?: string }>('/api/v1/version');
      return { success: true };
    } catch (error) {
      return this.connectionFailure(error);
    }
  }

  getLibraries(): Promise<GrimmoryLibrary[]> {
    return this.json<GrimmoryLibrary[]>('/api/v1/libraries');
  }

  /** Put a file in a library's folder. The server answers before it has the book. */
  uploadFile(file: GrimmoryUpload, libraryId: number, pathId: number): Promise<void> {
    return this.call(`/api/v1/files/upload?libraryId=${libraryId}&pathId=${pathId}`, { file });
  }

  listBooks(): Promise<GrimmoryBook[]> {
    return this.json<GrimmoryBook[]>('/api/v1/books');
  }

  getBook(bookId: number): Promise<GrimmoryBook> {
    return this.json<GrimmoryBook>(`/api/v1/books/${bookId}`);
  }

  fetchCover(bookId: number): Promise<Response> {
    return this.authorized(`/api/v1/media/book/${bookId}/cover`, {
      headers: { Accept: 'image/*' },
    });
  }

  /** A book's main file, or with `fileId` another format of it. */
  async downloadFile(bookId: number, fileId?: number): Promise<ArrayBuffer> {
    const file = fileId ? `/files/${fileId}` : '';
    const response = await this.authorized(`/api/v1/books/${bookId}${file}/download`, {
      headers: { Accept: '*/*' },
    });
    if (!response.ok) {
      throw new GrimmoryRequestError(response.status, await errorMessage(response));
    }
    return response.arrayBuffer();
  }

  private async content(
    bookId: number,
    bookType: GrimmoryBookType | null | undefined,
    range: string,
  ): Promise<Response> {
    const query = bookType ? `?bookType=${encodeURIComponent(bookType)}` : '';
    const response = await this.authorized(`/api/v1/books/${bookId}/content${query}`, {
      headers: { Accept: '*/*', Range: range },
    });
    if (!response.ok) {
      throw new GrimmoryRequestError(
        response.status,
        `Content request failed (${response.status})`,
      );
    }
    return response;
  }

  /** Bytes [start, end) of a book file, via an HTTP Range request. */
  async readContent(
    bookId: number,
    bookType: GrimmoryBookType | null | undefined,
    start: number,
    end: number,
  ): Promise<Uint8Array> {
    const response = await this.content(bookId, bookType, `bytes=${start}-${end - 1}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // A server that ignores Range sends the whole file from byte 0.
    return response.status === 206 ? bytes : bytes.slice(start, end);
  }

  /** A book file's length in bytes, from the Content-Range of a one-byte read. */
  async contentLength(
    bookId: number,
    bookType: GrimmoryBookType | null | undefined,
  ): Promise<number> {
    const response = await this.content(bookId, bookType, 'bytes=0-0');
    const bytes = await response.arrayBuffer();
    // A server that ignores Range sends the whole file.
    if (response.status !== 206) return bytes.byteLength;
    return Number(response.headers.get('Content-Range')?.split('/')[1]);
  }

  getAnnotations(bookId: number): Promise<GrimmoryAnnotation[]> {
    return this.json<GrimmoryAnnotation[]>(`/api/v1/annotations/book/${bookId}`);
  }

  createAnnotation(body: GrimmoryAnnotationCreate): Promise<GrimmoryAnnotation> {
    return this.json<GrimmoryAnnotation>('/api/v1/annotations', { method: 'POST', body });
  }

  updateAnnotation(id: number, body: GrimmoryAnnotationUpdate): Promise<GrimmoryAnnotation> {
    return this.json<GrimmoryAnnotation>(`/api/v1/annotations/${id}`, { method: 'PUT', body });
  }

  deleteAnnotation(id: number): Promise<void> {
    return this.call(`/api/v1/annotations/${id}`, { method: 'DELETE' }, true);
  }

  getBookmarks(bookId: number): Promise<GrimmoryBookmark[]> {
    return this.json<GrimmoryBookmark[]>(`/api/v1/bookmarks/book/${bookId}`);
  }

  createBookmark(body: GrimmoryBookmarkCreate): Promise<GrimmoryBookmark> {
    return this.json<GrimmoryBookmark>('/api/v1/bookmarks', { method: 'POST', body });
  }

  updateBookmark(id: number, body: GrimmoryBookmarkUpdate): Promise<GrimmoryBookmark> {
    return this.json<GrimmoryBookmark>(`/api/v1/bookmarks/${id}`, { method: 'PUT', body });
  }

  deleteBookmark(id: number): Promise<void> {
    return this.call(`/api/v1/bookmarks/${id}`, { method: 'DELETE' }, true);
  }

  getBookNotes(bookId: number): Promise<GrimmoryBookNote[]> {
    return this.json<GrimmoryBookNote[]>(`/api/v1/book-notes/book/${bookId}`);
  }

  saveBookNote(body: GrimmoryBookNoteSave): Promise<GrimmoryBookNote> {
    return this.json<GrimmoryBookNote>('/api/v1/book-notes', { method: 'POST', body });
  }

  deleteBookNote(id: number): Promise<void> {
    return this.call(`/api/v1/book-notes/${id}`, { method: 'DELETE' }, true);
  }

  getBookNotesV2(bookId: number): Promise<GrimmoryBookNoteV2[]> {
    return this.json<GrimmoryBookNoteV2[]>(`/api/v2/book-notes/book/${bookId}`);
  }

  createBookNoteV2(body: GrimmoryBookNoteV2Create): Promise<GrimmoryBookNoteV2> {
    return this.json<GrimmoryBookNoteV2>('/api/v2/book-notes', { method: 'POST', body });
  }

  deleteBookNoteV2(id: number): Promise<void> {
    return this.call(`/api/v2/book-notes/${id}`, { method: 'DELETE' }, true);
  }

  updateProgress(body: GrimmoryProgressUpdate): Promise<void> {
    return this.call('/api/v1/books/progress', { method: 'POST', body });
  }

  updateReadStatus(bookId: number, status: GrimmoryReadStatus): Promise<void> {
    return this.call('/api/v1/books/status', {
      method: 'POST',
      body: { bookIds: [bookId], status },
    });
  }

  getReadingSessions(bookId: number, page: number): Promise<GrimmorySessionPage> {
    return this.json<GrimmorySessionPage>(
      `/api/v1/reading-sessions/book/${bookId}?page=${page}&size=100`,
    );
  }

  recordReadingSession(body: GrimmoryReadingSession): Promise<void> {
    return this.call('/api/v1/reading-sessions', { method: 'POST', body });
  }
}
