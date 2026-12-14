import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import type { BookOrbitProxyPayload } from '@/types/bookorbit';
import type { BookOrbitSettings } from '@/types/settings';
import { isLanAddress } from '@/utils/network';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { withOriginSuppressed } from '@/app/opds/utils/opdsReq';
import { allowsSelfSignedCert, tlsFetch } from '@/utils/tls';
import { getAppVersion } from '@/utils/version';
import { getAPIBaseUrl, isTauriAppPlatform } from '../environment';
import { formatKoDatetime } from './noteMapping';
import type {
  BookOrbitVersionInfo,
  BookStateEntry,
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
    const raw = (config.serverUrl || '').trim().replace(/\/+$/, '');
    if (!raw) {
      throw new Error('BookOrbit serverUrl is required');
    }
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('BookOrbit serverUrl must use http or https');
    }
    this.serverUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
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

  private async requestManaged(
    endpoint: string,
    options: { method?: 'GET' | 'POST'; body?: string } = {},
  ): Promise<{ response: Response; clearTimer: () => void }> {
    const { method = 'GET', body } = options;
    const reserved = new Set([
      'accept',
      'x-auth-user',
      'x-auth-key',
      'content-type',
      'authorization',
    ]);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(normalizeCustomHeaders(this.config.customHeaders))) {
      if (!reserved.has(k.toLowerCase())) {
        headers[k] = v;
      }
    }
    headers['Accept'] = 'application/json';
    headers['X-Auth-User'] = this.config.username;
    headers['X-Auth-Key'] = this.config.userkey;
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    const clearTimer = () => clearTimeout(timer);
    try {
      if (this.isLanServer || isTauriAppPlatform()) {
        const doFetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
        const response = await tlsFetch(
          doFetch,
          `${this.serverUrl}/api/v1/koreader${endpoint}`,
          {
            method,
            headers: withOriginSuppressed(headers),
            body,
            redirect: 'error',
            signal: controller.signal,
          },
          allowsSelfSignedCert(this.config),
        );
        return { response, clearTimer };
      }

      const proxyBody: BookOrbitProxyPayload = {
        serverUrl: this.serverUrl,
        endpoint,
        method,
        headers,
        body: body ? (JSON.parse(body) as Record<string, unknown>) : undefined,
      };
      const response = await fetch(`${getAPIBaseUrl()}/bookorbit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(proxyBody),
        signal: controller.signal,
      });
      return { response, clearTimer };
    } catch (err) {
      clearTimer();
      throw err;
    }
  }

  private async requestJson<T>(
    endpoint: string,
    options: { method?: 'GET' | 'POST'; body?: string } = {},
  ): Promise<T> {
    const { response, clearTimer } = await this.requestManaged(endpoint, options);
    try {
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
    } finally {
      clearTimer();
    }
  }

  private postJson<T>(endpoint: string, payload: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>(endpoint, {
      method: 'POST',
      body: JSON.stringify({ ...this.deviceFields(), ...payload }),
    });
  }

  async connect(): Promise<{ success: boolean; message?: string; capabilities?: string[] }> {
    try {
      const { response: authResponse, clearTimer } = await this.requestManaged('/users/auth');
      let data: unknown = null;
      try {
        if (!authResponse.ok) {
          await authResponse.body?.cancel().catch(() => {});
          if (authResponse.status === 401) {
            return { success: false, message: 'Invalid credentials.' };
          }
          return {
            success: false,
            message: `Authorization failed with status: ${authResponse.status}`,
          };
        }
        // A wrong Server URL can land on a web UI that answers 200 with HTML.
        data = await authResponse.json().catch(() => null);
      } finally {
        clearTimer();
      }
      if (typeof data !== 'object' || data === null) {
        return { success: false, message: 'Not a BookOrbit server. Check the Server URL.' };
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
