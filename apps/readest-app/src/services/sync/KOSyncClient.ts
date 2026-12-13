import { md5 } from 'js-md5';
import { Book } from '@/types/book';
import { KOSyncFilenameFormat, KOSyncSettings } from '@/types/settings';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { KoSyncProxyPayload } from '@/types/kosync';
import { isLanAddress } from '@/utils/network';
import { getUserLang, makeSafeFilename } from '@/utils/misc';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { allowsSelfSignedCert, tlsFetch } from '@/utils/tls';
import { getAPIBaseUrl, isTauriAppPlatform } from '../environment';

// A name map picks `preferredLang` when given, else its first entry: the name
// as written in the book (foliate lists alternate scripts after it).
const getContributorName = (contributor: unknown, preferredLang?: string): string => {
  if (typeof contributor === 'string') return contributor.trim();
  if (!contributor || typeof contributor !== 'object') return '';

  const name = (contributor as { name?: unknown }).name;
  if (typeof name === 'string') return name.trim();
  if (!name || typeof name !== 'object') return '';

  const names = name as Record<string, unknown>;
  const preferredName = preferredLang ? names[preferredLang] : undefined;
  if (typeof preferredName === 'string' && preferredName.trim()) return preferredName.trim();

  const fallbackName = Object.values(names).find(
    (value): value is string => typeof value === 'string' && !!value.trim(),
  );
  return fallbackName?.trim() ?? '';
};

const getMetadataAuthors = (book: Book): string => {
  const contributors = book.metadata?.author as unknown;
  if (!Array.isArray(contributors)) return book.author;

  const authors = contributors.map((c) => getContributorName(c, getUserLang())).filter(Boolean);
  return authors.length > 0 ? authors.join('\n') : book.author;
};

/**
 * The file name a format gives the book. Author - Title and Title - Author
 * follow KOReader's OPDS browser, which names a download from the feed's
 * title and authors (joined with ", "), drops the authors when there are
 * none, and replaces the characters util.replaceAllInvalidChars does.
 */
export const formatKOSyncFilename = (book: Book, format: KOSyncFilenameFormat): string => {
  if (format === 'original') {
    return book.originalFilename || `${book.title}.${book.format.toLowerCase()}`;
  }
  const contributors = book.metadata?.author as unknown;
  // Not the UI language: every device must hash the same name for a book.
  const names = (Array.isArray(contributors) ? contributors : [contributors])
    .map((c) => getContributorName(c))
    .filter(Boolean);
  const authors = (names.length > 0 ? names : [book.author].filter(Boolean)).join(', ');
  const name = !authors
    ? book.title
    : format === 'author-title'
      ? `${authors} - ${book.title}`
      : `${book.title} - ${authors}`;
  return `${name.replace(/[\\/:*?"<>|]/g, '_').replace(/[.\s]+$/, '')}.${book.format.toLowerCase()}`;
};

/** The file name the File Name checksum hashes: the book's own, else the format's. */
export const getKOSyncFilename = (book: Book, format: KOSyncFilenameFormat = 'original') =>
  book.metadata?.kosyncFilename || formatKOSyncFilename(book, format);

/**
 * Interface for KOSync progress response from the server
 */
export interface KoSyncProgress {
  document?: string;
  progress?: string;
  percentage?: number;
  timestamp?: number;
  device?: string;
  device_id?: string;
}

export class KOSyncClient {
  private config: KOSyncSettings;
  private isLanServer: boolean;
  private usesHttpAuth: boolean = false;
  /** Why the last progress read or write failed, or null when it didn't. */
  lastError: string | null = null;

  constructor(config: KOSyncSettings) {
    this.config = config;
    this.config.serverUrl = config.serverUrl.replace(/\/$/, '');
    this.isLanServer = isLanAddress(this.config.serverUrl);
  }

  private async request(
    endpoint: string,
    options: {
      method?: 'GET' | 'POST' | 'PUT';
      body?: BodyInit | null;
      headers?: HeadersInit;
      useAuth?: boolean;
    } = {},
  ): Promise<Response> {
    const { method = 'GET', body, headers: additionalHeaders, useAuth = true } = options;

    const buildHeaders = (): Headers => {
      const headers = new Headers(normalizeCustomHeaders(this.config.customHeaders));
      new Headers(additionalHeaders || {}).forEach((value, key) => headers.set(key, value));
      if (useAuth) {
        if (this.usesHttpAuth && this.config.password) {
          const credentials = btoa(`${this.config.username}:${this.config.password}`);
          headers.set('Authorization', `Basic ${credentials}`);
        } else {
          headers.set('X-Auth-User', this.config.username);
          headers.set('X-Auth-Key', this.config.userkey);
        }
      }
      return headers;
    };

    const attempt = async (): Promise<Response> => {
      const headers = buildHeaders();

      if (this.isLanServer || isTauriAppPlatform()) {
        const fetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
        const directUrl = `${this.config.serverUrl}${endpoint}`;

        return await tlsFetch(
          fetch,
          directUrl,
          {
            method,
            headers: {
              accept: 'application/vnd.koreader.v1+json',
              ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
              ...Object.fromEntries(headers.entries()),
            },
            body,
          },
          allowsSelfSignedCert(this.config),
        );
      }

      const proxyUrl = `${getAPIBaseUrl()}/kosync`;
      const proxyBody: KoSyncProxyPayload = {
        serverUrl: this.config.serverUrl,
        endpoint,
        method,
        headers: Object.fromEntries(headers.entries()),
        body: body ? JSON.parse(body as string) : undefined,
      };

      return await fetch(proxyUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(proxyBody),
      });
    };

    let response = await attempt();
    // some versions of CWA return status code 400 for auth failure, so check for both.
    if (response.status === 401 || response.status === 400) {
      // traditional auth failed; attempt one more time with HTTP auth
      this.usesHttpAuth = true;

      response = await attempt();
      if (!response.ok) {
        // this one failed too, revert to traditional auth
        this.usesHttpAuth = false;
      }
    }

    return response;
  }

  /** Read-only login check. Unlike {@link connect}, it never registers an account. */
  async checkConnection(): Promise<{ success: boolean; message?: string }> {
    try {
      const response = await this.request('/users/auth');
      if (response.status === 401) return { success: false, message: 'Invalid credentials.' };
      if (!response.ok) return { success: false, message: `HTTP ${response.status}` };
      if (!(await this.isKoSyncJsonResponse(response))) {
        return { success: false, message: 'Not a KOReader Sync server. Check the Server URL.' };
      }
      return { success: true };
    } catch (e) {
      return { success: false, message: (e as Error).message || 'Connection error.' };
    }
  }

  /**
   * Connects to the KOSync server with authentication
   * @param username - The username for authentication
   * @param password - The password for authentication
   * @returns Promise with success status and optional message
   */
  async connect(
    username: string,
    password: string,
  ): Promise<{ success: boolean; message?: string }> {
    const userkey = md5(password);

    try {
      const authResponse = await this.request('/users/auth', {
        method: 'GET',
        useAuth: true,
      });

      if (authResponse.ok) {
        // A wrong Server URL can land on the host's web UI, which answers 200
        // with an HTML page. Only treat the response as a successful login when
        // it's an actual KOReader Sync JSON response, otherwise the user is
        // silently "connected" to an endpoint that can never sync.
        if (!(await this.isKoSyncJsonResponse(authResponse))) {
          return { success: false, message: 'Not a KOReader Sync server. Check the Server URL.' };
        }
        return { success: true, message: 'Login successful.' };
      }

      if (authResponse.status === 401) {
        const registerResponse = await this.request('/users/create', {
          method: 'POST',
          useAuth: false,
          body: JSON.stringify({ username, password: userkey }),
        });

        if (registerResponse.ok) {
          if (!(await this.isKoSyncJsonResponse(registerResponse))) {
            return { success: false, message: 'Not a KOReader Sync server. Check the Server URL.' };
          }
          return { success: true, message: 'Registration successful.' };
        }

        const regError = await registerResponse.json().catch(() => ({}));
        if (registerResponse.status === 402) {
          return { success: false, message: 'Invalid credentials.' };
        }
        return { success: false, message: regError.message || 'Registration failed.' };
      }

      const errorBody = await authResponse.json().catch(() => ({}));
      return {
        success: false,
        message: errorBody.message || `Authorization failed with status: ${authResponse.status}`,
      };
    } catch (e) {
      console.error('KOSync connection failed', e);
      return { success: false, message: (e as Error).message || 'Connection error.' };
    }
  }

  /**
   * Retrieves the reading progress for a specific book from the server
   * @param book - The book to get progress for
   * @returns Promise with the progress data or null if not found
   */
  async getProgressResult(
    book: Book,
  ): Promise<{ progress: KoSyncProgress | null; error: string | null }> {
    this.lastError = null;
    if (!this.config.userkey) return { progress: null, error: null };

    const documentHash = this.getDocumentDigest(book);
    if (!documentHash) return { progress: null, error: null };

    try {
      const response = await this.request(`/syncs/progress/${documentHash}`);

      if (!response.ok) {
        console.error(
          `KOSync: Failed to get progress for ${book.title}. Status: ${response.status}`,
        );
        // 404 is a book the server has no position for, not a failed sync.
        const error = response.status !== 404 ? `HTTP ${response.status}` : null;
        this.lastError = error;
        return { progress: null, error };
      }

      const data: KoSyncProgress = await response.json();
      if (!data || typeof data !== 'object') {
        this.lastError = null;
        return { progress: null, error: null };
      }
      // Key validity on an actual position, not on `document`: KOSync-compatible
      // servers don't all echo the document hash back on GET (koreader-sync only
      // returns progress/percentage/device/device_id/timestamp), and dropping
      // those replies left the reader on its stale local position — which it
      // then pushed back over the newer remote one.
      const hasPosition =
        (typeof data.progress === 'string' && data.progress.length > 0) ||
        (typeof data.percentage === 'number' && Number.isFinite(data.percentage));
      this.lastError = null;
      if (!hasPosition) return { progress: null, error: null };
      return { progress: { ...data, document: data.document || documentHash }, error: null };
    } catch (e) {
      console.error('KOSync getProgress failed', e);
      const error = (e as Error).message || 'Connection error.';
      this.lastError = error;
      return { progress: null, error };
    }
  }

  async getProgress(book: Book): Promise<KoSyncProgress | null> {
    return (await this.getProgressResult(book)).progress;
  }

  /**
   * Updates the reading progress for a specific book on the server
   * @param book - The book to update progress for
   * @param progress - The current reading progress position
   * @param percentage - The reading completion percentage
   * @returns Promise with boolean indicating success
   */
  async updateProgress(book: Book, progress: string, percentage: number): Promise<boolean> {
    this.lastError = null;
    if (!this.config.userkey) return false;

    const documentHash = this.getDocumentDigest(book);
    if (!documentHash) return false;

    const payload = {
      document: documentHash,
      progress,
      percentage,
      device: this.config.deviceName,
      device_id: this.config.deviceId,
      // The optional metadata field KOReader 2026.05+ sends when "Send
      // document metadata" is enabled (koreader/koreader#15306), also
      // implemented by CrossPoint 1.5.0+. The official server ignores it;
      // custom servers may use it to identify the book behind the hash.
      // `authors` is a single string in KOReader's format, newline-joined
      // when there are several. Book.author uses locale-specific display
      // punctuation, so recover the individual names from structured metadata.
      // The extension is the lowercased format, the same value as EXTS in
      // libs/document, not imported here so this client stays off the document
      // lib's foliate-js dependency chain.
      ...(this.config.sendMetadata && {
        metadata: {
          filename: `${makeSafeFilename(book.sourceTitle || book.title)}.${book.format.toLowerCase()}`,
          title: book.title,
          authors: getMetadataAuthors(book),
        },
      }),
    };

    try {
      const response = await this.request('/syncs/progress', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        console.error(
          `KOSync: Failed to update progress for ${book.title}. Status: ${response.status}`,
        );
        this.lastError = `HTTP ${response.status}`;
        return false;
      }
      return true;
    } catch (e) {
      console.error('KOSync updateProgress failed', e);
      this.lastError = (e as Error).message || 'Connection error.';
      return false;
    }
  }

  /**
   * A genuine KOReader Sync server replies with a JSON object (e.g.
   * `{ "authorized": "OK" }`). A misconfigured Server URL that hits a static
   * web UI returns an HTML page instead, which fails JSON parsing — use that to
   * tell the two apart.
   */
  private async isKoSyncJsonResponse(response: Response): Promise<boolean> {
    const data = await response.json().catch(() => null);
    return typeof data === 'object' && data !== null;
  }

  getDocumentDigest(book: Book): string {
    if (this.config.checksumMethod === 'filename') {
      return md5(getKOSyncFilename(book, this.config.filenameFormat));
    }
    return book.metadata?.absFileHash ?? book.hash;
  }
}
