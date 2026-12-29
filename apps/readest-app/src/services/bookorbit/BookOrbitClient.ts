import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import type { BookOrbitProxyPayload } from '@/types/bookorbit';
import type { BookOrbitSettings } from '@/types/settings';
import { isLanAddress } from '@/utils/network';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { allowsSelfSignedCert, tlsFetch } from '@/utils/tls';
import { stubTranslation as _ } from '@/utils/misc';
import { getAppVersion } from '@/utils/version';
import { getAPIBaseUrl, isTauriAppPlatform } from '../environment';
import { BookOrbitAuthError, BookOrbitClient as BookOrbitRestClient } from './client';
import { formatKoDatetime } from './noteMapping';
import type {
  BookOrbitVersionInfo,
  BookStateEntry,
  CatalogManifestPage,
  BookmarkAckBook,
  BookmarkExchangeBookRequest,
  BookmarkExchangeResponse,
  ExchangeAckBook,
  ExchangeBookRequest,
  ExchangeResponse,
  MatchCheckBook,
  MatchCheckResponse,
  PageStatsBookWire,
  PluginDeviceFields,
} from './types';

// A wrong Server URL can land on a web UI that answers 200 with HTML.
const NOT_BOOKORBIT = _('Not a BookOrbit server. Check the Server URL.');

export class BookOrbitRequestError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'BookOrbitRequestError';
    this.status = status;
  }
}

/**
 * Client for the BookOrbit KOReader plugin API at {server}/api/v1/koreader.
 * Auth is KOSync-style (x-auth-user / x-auth-key = md5(password)); credentials
 * are minted in BookOrbit's web UI (Settings > Integrations > KOReader) — this
 * client never self-registers.
 */
export class BookOrbitClient {
  private config: BookOrbitSettings;
  private serverUrl: string;
  private isLanServer: boolean;
  private versionInfo: BookOrbitVersionInfo | null = null;

  constructor(config: BookOrbitSettings) {
    this.config = config;
    this.serverUrl = config.serverUrl.replace(/\/+$/, '');
    this.isLanServer = isLanAddress(this.serverUrl);
  }

  private deviceFields(): PluginDeviceFields {
    return {
      deviceId: this.config.deviceId,
      deviceModel: (this.config.deviceName || 'Readest').slice(0, 100),
      pluginVersion: `readest-${getAppVersion()}`.slice(0, 20),
      // Always the UTC frame — see formatKoDatetime; keys derived from
      // server-minted datetimes then agree across Readest devices.
      deviceTime: formatKoDatetime(Date.now()),
    };
  }

  private async request(
    endpoint: string,
    options: { method?: 'GET' | 'POST'; body?: string; direct?: boolean } = {},
  ): Promise<Response> {
    const { method = 'GET', body, direct = false } = options;
    const headers: Record<string, string> = {
      ...normalizeCustomHeaders(this.config.customHeaders),
      Accept: 'application/json',
      'X-Auth-User': this.config.username,
      'X-Auth-Key': this.config.userkey,
    };
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
    }

    if (direct || this.isLanServer || isTauriAppPlatform()) {
      const fetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
      return await tlsFetch(
        fetch,
        `${this.serverUrl}/api/v1/koreader${endpoint}`,
        { method, headers, body },
        allowsSelfSignedCert(this.config),
      );
    }

    const proxyBody: BookOrbitProxyPayload = {
      serverUrl: this.serverUrl,
      endpoint,
      method,
      headers,
      body: body ? (JSON.parse(body) as Record<string, unknown>) : undefined,
    };
    return await fetch(`${getAPIBaseUrl()}/bookorbit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(proxyBody),
    });
  }

  private async requestJson<T>(
    endpoint: string,
    options: { method?: 'GET' | 'POST'; body?: string; direct?: boolean } = {},
  ): Promise<T> {
    const response = await this.request(endpoint, options);
    if (!response.ok) {
      let message = `BookOrbit request failed with status ${response.status}`;
      const data: unknown = await response.json().catch(() => null);
      if (data && typeof data === 'object' && 'message' in data) {
        const serverMessage = (data as { message: unknown }).message;
        if (typeof serverMessage === 'string' && serverMessage) message = serverMessage;
      }
      throw new BookOrbitRequestError(response.status, message);
    }
    return (await response.json()) as T;
  }

  private postJson<T>(endpoint: string, payload: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(endpoint, {
      method: 'POST',
      body: JSON.stringify({ ...this.deviceFields(), ...payload }),
    });
  }

  /** Checks each credential the connection has: the API key, the KOReader login or both. */
  async connect(): Promise<{ success: boolean; message?: string; capabilities?: string[] }> {
    const key = this.config.apiKey ? await this.checkApiKey(this.config.apiKey) : undefined;
    if (!this.config.userkey) {
      return { success: !key, message: key?.message };
    }
    if (key?.refused) return { success: false, message: key.message };
    const login = await this.checkLogin();
    // The web app reaches the KOReader API through a proxy, but the REST API
    // only where the server allows it. The apps can still use the key.
    return login.success && key
      ? { ...login, message: _('Connected, but the API key could not be checked.') }
      : login;
  }

  /** Undefined when the server accepts the key. */
  private async checkApiKey(
    apiKey: string,
  ): Promise<{ refused: boolean; message: string } | undefined> {
    const { serverUrl, username, customHeaders } = this.config;
    const client = new BookOrbitRestClient(
      {
        serverUrl,
        username,
        customHeaders,
        apiKey,
        allowSelfSignedCert: allowsSelfSignedCert(this.config),
      },
      { onTokensUpdated: () => {} },
    );
    try {
      return (await client.checkAuth()) ? undefined : { refused: false, message: NOT_BOOKORBIT };
    } catch (e) {
      if (e instanceof BookOrbitAuthError) {
        return { refused: true, message: _('Invalid or expired API key.') };
      }
      if (e instanceof SyntaxError) {
        return { refused: false, message: NOT_BOOKORBIT };
      }
      return { refused: false, message: (e as Error).message || 'Connection error.' };
    }
  }

  private async checkLogin(): Promise<{
    success: boolean;
    message?: string;
    capabilities?: string[];
  }> {
    try {
      const authResponse = await this.request('/users/auth');
      if (!authResponse.ok) {
        if (authResponse.status === 401) {
          return { success: false, message: _('Invalid username or password.') };
        }
        return {
          success: false,
          message: `Authorization failed with status: ${authResponse.status}`,
        };
      }
      const data: unknown = await authResponse.json().catch(() => null);
      if (typeof data !== 'object' || data === null) {
        return { success: false, message: NOT_BOOKORBIT };
      }
      try {
        const version = await this.getVersion();
        return { success: true, capabilities: version.capabilities };
      } catch {
        return {
          success: true,
          capabilities: [],
          message: 'Connected, but the server does not expose the BookOrbit plugin API.',
        };
      }
    } catch (e) {
      return { success: false, message: (e as Error).message || 'Connection error.' };
    }
  }

  async getVersion(): Promise<BookOrbitVersionInfo> {
    if (!this.versionInfo) {
      this.versionInfo = await this.requestJson<BookOrbitVersionInfo>('/plugin/version');
    }
    return this.versionInfo;
  }

  /**
   * File id -> the file's partial MD5 (KOReader's book id, and Readest's book
   * hash), for every file the user can see. The REST library listing leaves
   * the hash out. Fetched from the server directly, like that listing: the
   * catalog is not on the web proxy's endpoint list.
   */
  async getFileHashes(): Promise<Map<number, string>> {
    const hashes = new Map<number, string>();
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const page: CatalogManifestPage = await this.requestJson<CatalogManifestPage>(
        `/plugin/catalog/manifest?size=200${query}`,
        { direct: true },
      );
      for (const item of page.items ?? []) {
        for (const file of item.files ?? []) {
          if (file.fileHash) hashes.set(file.id, file.fileHash);
        }
      }
      cursor = page.hasNext ? page.nextCursor : null;
    } while (cursor);
    return hashes;
  }

  /**
   * When the file was last read on any device, 0 if never. The REST library
   * listing has no time for its progress, and REST's own progress rows keep
   * theirs when a KOReader client writes one.
   */
  async getProgressTime(fileHash: string): Promise<number> {
    const { timestamp = 0 } = await this.requestJson<{ timestamp?: number }>(
      `/syncs/progress/${fileHash}`,
      { direct: true },
    );
    return timestamp * 1000;
  }

  async matchCheck(books: MatchCheckBook[]): Promise<MatchCheckResponse> {
    return await this.postJson<MatchCheckResponse>('/plugin/match-check', {
      hashes: books.map((book) => book.hash),
      // The server validates title <= 500 and authors <= 1000 chars and rejects
      // the whole request otherwise, which would leave the book unregistered.
      books: books.map((book) => ({
        ...book,
        title: book.title?.slice(0, 500),
        authors: book.authors?.slice(0, 1000),
      })),
    });
  }

  async exchangeAnnotations(books: ExchangeBookRequest[]): Promise<ExchangeResponse> {
    return await this.postJson<ExchangeResponse>('/plugin/annotations/exchange', { books });
  }

  async ackAnnotations(books: ExchangeAckBook[]): Promise<void> {
    await this.postJson<unknown>('/plugin/annotations/exchange-ack', { books });
  }

  async exchangeBookmarks(books: BookmarkExchangeBookRequest[]): Promise<BookmarkExchangeResponse> {
    return await this.postJson<BookmarkExchangeResponse>('/plugin/bookmarks/exchange', { books });
  }

  async ackBookmarks(books: BookmarkAckBook[]): Promise<void> {
    await this.postJson<unknown>('/plugin/bookmarks/exchange-ack', { books });
  }

  async uploadPageStats(books: PageStatsBookWire[]): Promise<void> {
    await this.postJson<unknown>('/plugin/page-stats', { books });
  }

  async uploadBookStates(books: BookStateEntry[]): Promise<void> {
    await this.postJson<unknown>('/plugin/book-states', { books });
  }
}
