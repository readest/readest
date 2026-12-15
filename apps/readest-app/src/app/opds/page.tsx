'use client';

import clsx from 'clsx';
import { useEffect, useState, useCallback, useRef, useMemo, useId } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { isOPDSCatalog, getPublication, getFeed, getOpenSearch } from 'foliate-js/opds.js';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { isWebAppPlatform } from '@/services/environment';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { downloadFile } from '@/libs/storage';
import { Toast } from '@/components/Toast';
import { useThemeStore } from '@/store/themeStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { saveSysSettings } from '@/helpers/settings';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { queueOPDSBookUploads } from '@/services/opds/cloudUpload';
import { sanitizeDownloadFilename } from '@/services/opds/download';
import { useTransferManager } from '@/hooks/useTransferQueue';
import { useTheme } from '@/hooks/useTheme';
import { useLibrary } from '@/hooks/useLibrary';
import { useLibraryFileSync } from '@/app/library/hooks/useLibraryFileSync';
import { eventDispatcher } from '@/utils/event';
import { navigateToReader } from '@/utils/nav';
import { getFileExtFromMimeType } from '@/libs/document';
import { OPDSFeed, OPDSPublication, OPDSSearch, REL } from '@/types/opds';
import {
  expandOPDSSearchTemplate,
  getFileExtFromPath,
  getSafeDOMParserMimeType,
  isSearchLink,
  looksLikeXMLContent,
  MIME,
  normalizeOpenSearchTemplates,
  parseMediaType,
  parseOPDSXML,
  resolveURL,
} from './utils/opdsUtils';
import {
  getProxiedURL,
  fetchWithAuth,
  probeAuth,
  needsProxy,
  probeFilename,
} from './utils/opdsReq';
import { getPublicationDetailHref, parsePublicationDocument } from './utils/opdsPublication';
import { ImportError } from '@/services/errors';
import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import {
  findBookByOPDSSources,
  upsertOPDSEntryMapping,
  upsertOPDSSourceMapping,
} from '@/services/opds/sourceMap';
import {
  getEntryId,
  isValidOPDSJsonFeed,
  normalizeResponseBaseURL,
} from '@/services/opds/feedChecker';
import { isSameOriginAsCatalog, resolveSafeHttpURL } from '@/services/opds/virtualFeed';
import { useOPDSVirtualLibraryStore } from '@/store/opdsVirtualLibraryStore';
import { applyOPDSCover, fetchCachedOPDSImageUrl, getOPDSCoverHref } from '@/services/opds/cover';
import {
  applyOPDSMetadata,
  getOPDSBookMetadata,
  getOPDSLocalizedText,
} from '@/services/opds/metadata';
import { buildPseStreamFileName } from '@/services/opds/pseStream';
import { md5 } from '@/utils/md5';
import { makeOpdsAudioFilePath, opdsAudioIdentity } from '@/services/opds/audiobook';
import {
  makeBookOrbitAudioFilePath,
  matchBookOrbitAudiobook,
} from '@/services/bookorbit/audiobookId';
import { autoPairBookOrbitAudiobook, loadEbookChapterIds } from '@/services/bookorbit/autoPair';
import { BookOrbitClient } from '@/services/bookorbit/client';
import { pickAudioLinks } from '@/services/opds/audiobook';
import type { OpdsAudioTrackLink } from '@/services/opds/audiobook';
import type { Book } from '@/types/book';
import { FeedView } from './components/FeedView';
import type { DownloadBatch } from './components/BatchDownloadDialog';
import { PublicationView } from './components/PublicationView';
import { SearchView } from './components/SearchView';
import { Navigation } from './components/Navigation';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { closeOPDSBrowser, stashOPDSReturnTarget } from './utils/opdsClose';
import { findExistingBookForPublication } from './utils/findExistingBook';
import Dialog from '@/components/Dialog';
import { uniqueId } from '@/utils/misc';
import { getHorizontalInsetStyle } from '@/utils/insets';
import {
  allowsSelfSignedCert,
  allowsSelfSignedCertAt,
  type SelfSignedCertOption,
} from '@/utils/tls';

type ViewMode = 'feed' | 'publication' | 'search' | 'loading' | 'error';

interface OPDSState {
  feed?: OPDSFeed;
  publication?: OPDSPublication;
  search?: OPDSSearch;
  baseURL: string;
  currentURL: string;
  startURL?: string;
}

interface HistoryEntry {
  url: string;
  state: OPDSState;
  viewMode: ViewMode;
  selectedPublication: { groupIndex: number; itemIndex: number } | null;
}

const MAX_DISCOVERY_DEPTH = 3;

const unwrapProxiedResponseURL = normalizeResponseBaseURL;

export default function BrowserPage() {
  const _ = useTranslation();
  const router = useRouter();
  const { appService, envConfig } = useEnv();
  const { user } = useAuth();
  const { libraryLoaded } = useLibrary();
  // Subscribe to library so the publication detail page can detect copies
  // already imported (shown as "Open & Read" instead of "Download"), and
  // re-evaluate whenever a download finishes or a book is removed.
  const library = useLibraryStore((s) => s.library);
  const { safeAreaInsets, isRoundedWindow, isIPhoneDuo } = useThemeStore();
  const { settings } = useSettingsStore();
  const [viewMode, setViewMode] = useState<ViewMode>('loading');
  const [state, setState] = useState<OPDSState>({
    baseURL: '',
    currentURL: '',
  });
  const [selectedPublication, setSelectedPublication] = useState<{
    groupIndex: number;
    itemIndex: number;
  } | null>(null);

  const [error, setError] = useState<Error | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [showAddCatalog, setShowAddCatalog] = useState(false);
  const [newCatalogName, setNewCatalogName] = useState('');
  const catalogNameId = useId();

  const searchParams = useSearchParams();
  const catalogUrl = searchParams?.get('url') || '';
  const catalogId = searchParams?.get('id') || '';
  const catalog = settings.opdsCatalogs?.find((catalog) => catalog.id === catalogId);
  const catalogSourceId = catalog?.contentId || catalogId || catalogUrl;
  // Captured once at mount so the restore effect targets exactly the
  // detail the URL described when /opds first loaded — typically after a
  // Reader → webview-back. Subsequent in-page navigation can mutate the
  // `pub` query param via handleBack/handlePublicationSelect without
  // re-triggering restoration.
  const initialPubMarkerRef = useRef<string | null>(searchParams?.get('pub') ?? null);
  const didRestorePubRef = useRef(false);
  // Remembers the (url,id) pair that the mount-load effect has already
  // kicked off a fetch for. Without this, any unrelated change to the
  // `settings` zustand store re-runs the effect, re-fetches the same
  // feed, resets viewMode to 'feed', and clobbers a publication detail
  // that the restore effect just brought back. Tracking the pair lets us
  // ignore those spurious re-runs while still honoring genuine URL/id
  // changes (e.g. an in-page navigation that mutates `catalogUrl`).
  const lastLoadedKeyRef = useRef<string | null>(null);
  const usernameRef = useRef<string | null | undefined>(undefined);
  const passwordRef = useRef<string | null | undefined>(undefined);
  const customHeadersRef = useRef<Record<string, string>>({});
  // The saved catalog whose certificate choice applies (to its own origin).
  const certOwnerRef = useRef<SelfSignedCertOption & { url?: string }>({});
  const catalogOriginUrlRef = useRef<string | undefined>(undefined);
  const startURLRef = useRef<string | null | undefined>(undefined);
  const loadingOPDSRef = useRef(false);
  const errorBackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyIndexRef = useRef(-1);
  const isNavigatingHistoryRef = useRef(false);
  const searchTermRef = useRef('');

  useEffect(() => {
    return () => {
      if (errorBackTimeoutRef.current) {
        clearTimeout(errorBackTimeoutRef.current);
        errorBackTimeoutRef.current = null;
      }
    };
  }, []);

  useTheme({ systemUIVisible: false });
  useTransferManager(libraryLoaded);
  // A download imports the book here, off the library screen: publish it to
  // library.json on WebDAV / Google Drive / S3 too (#7464).
  useLibraryFileSync();

  useEffect(() => {
    startURLRef.current = state.startURL;
  }, [state.startURL]);

  useEffect(() => {
    historyIndexRef.current = historyIndex;
  }, [historyIndex]);

  const addToHistory = useCallback(
    (
      url: string,
      newState: OPDSState,
      viewMode: ViewMode,
      selectedPub: { groupIndex: number; itemIndex: number } | null = null,
    ) => {
      const newEntry: HistoryEntry = {
        url,
        state: newState,
        viewMode,
        selectedPublication: selectedPub,
      };
      setHistory((prev) => [...prev.slice(0, historyIndexRef.current + 1), newEntry]);
      setHistoryIndex((prev) => prev + 1);
    },
    [],
  );

  const quickSearch = useCallback((search: OPDSSearch, baseURL: string, searchTerms: string) => {
    if (searchTerms) {
      const formData: Record<string, string> = {};
      search.params?.forEach((param) => {
        if (param.name === 'count') {
          formData[param.name] = '20';
        } else if (param.name === 'startPage') {
          formData[param.name] = '1';
        } else if (param.name === 'searchTerms') {
          formData[param.name] = searchTerms;
        } else {
          formData[param.name] = param.value || '';
        }
      });
      const map = new Map<string | undefined, Map<string, string>>();

      for (const param of search.params || []) {
        const value = formData[param.name] || '';
        const ns = param.ns ?? undefined;

        if (map.has(ns)) {
          map.get(ns)!.set(param.name, value);
        } else {
          map.set(ns, new Map([[param.name, value]]));
        }
      }

      const searchURL = search.search(map);
      const resolvedURL = resolveSafeHttpURL(searchURL, baseURL);
      if (resolvedURL) {
        handleNavigate(resolvedURL, true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadOPDS = useCallback(
    async (
      url: string,
      options: {
        skipHistory?: boolean;
        isSearch?: boolean;
        depth?: number;
        visited?: Set<string>;
      } = {},
    ) => {
      const { skipHistory = false, isSearch = false, depth = 0 } = options;

      if (depth === 0) {
        if (loadingOPDSRef.current) return;
        loadingOPDSRef.current = true;
        if (errorBackTimeoutRef.current) {
          clearTimeout(errorBackTimeoutRef.current);
          errorBackTimeoutRef.current = null;
        }
      }

      setViewMode('loading');
      setError(null);

      try {
        const safeUrl = resolveSafeHttpURL(url);
        if (!safeUrl) {
          throw new Error(_('Invalid OPDS URL'));
        }
        const visited = options.visited ?? new Set<string>([safeUrl]);
        const useProxy = isWebAppPlatform();
        const originUrl = catalogOriginUrlRef.current || startURLRef.current;
        const sameOrigin = !originUrl || isSameOriginAsCatalog(safeUrl, originUrl);
        const username = sameOrigin ? usernameRef.current || '' : '';
        const password = sameOrigin ? passwordRef.current || '' : '';
        const customHeaders = sameOrigin ? customHeadersRef.current : {};
        const res = await fetchWithAuth(
          safeUrl,
          username,
          password,
          useProxy,
          {},
          customHeaders,
          allowsSelfSignedCertAt(certOwnerRef.current, safeUrl),
        );

        if (!res.ok) {
          if (isSearch && res.status === 404) {
            const warnMessage = _('No search results found');
            eventDispatcher.dispatch('toast', {
              message: warnMessage,
              timeout: 2000,
              type: 'warning',
            });
            setViewMode('search');
            return;
          } else {
            const errorMessage = _('Failed to load OPDS feed: {{status}} {{statusText}}', {
              status: res.status,
              statusText: res.statusText,
            });
            eventDispatcher.dispatch('toast', {
              message: errorMessage,
              timeout: 5000,
              type: 'error',
            });
            errorBackTimeoutRef.current = setTimeout(() => {
              errorBackTimeoutRef.current = null;
              // router.back() (not closeOPDSBrowser) so the user can
              // resume their browser history if the catalog was just
              // temporarily down. stashOPDSReturnTarget ensures the
              // deep-link still applies when back lands on /library.
              stashOPDSReturnTarget(searchParams);
              router.back();
            }, 5000);
            throw new Error(errorMessage);
          }
        }

        const currentStartURL = startURLRef.current || safeUrl;
        const responseURL = unwrapProxiedResponseURL(res.url, safeUrl);
        const text = await res.text();

        if (looksLikeXMLContent(text)) {
          const doc = parseOPDSXML(text);
          const {
            documentElement: { localName },
          } = doc;

          if (localName === 'feed') {
            const feed = getFeed(doc) as OPDSFeed;
            const newState = {
              feed,
              baseURL: responseURL,
              currentURL: url,
              startURL: currentStartURL || responseURL,
            };
            setState(newState);
            setViewMode('feed');
            setSelectedPublication(null);
            if (!skipHistory) {
              addToHistory(url, newState, 'feed', null);
            }
          } else if (localName === 'entry') {
            const publication = getPublication(doc.documentElement) as OPDSPublication;
            const newState = {
              publication,
              baseURL: responseURL,
              currentURL: url,
              startURL: currentStartURL || responseURL,
            };
            setState(newState);
            setViewMode('publication');
            setSelectedPublication(null);

            if (!skipHistory) {
              addToHistory(url, newState, 'publication', null);
            }
          } else if (localName === 'OpenSearchDescription') {
            const search = getOpenSearch(normalizeOpenSearchTemplates(doc)) as OPDSSearch;
            const newState = {
              search,
              baseURL: responseURL,
              currentURL: url,
              startURL: currentStartURL || responseURL,
            };
            setState(newState);
            if (searchTermRef.current) {
              loadingOPDSRef.current = false;
              quickSearch(search, responseURL, searchTermRef.current);
            } else {
              setViewMode('search');
              setSelectedPublication(null);
            }
            if (!skipHistory) {
              addToHistory(url, newState, 'search', null);
            }
          } else {
            const contentType = res.headers.get('Content-Type') ?? MIME.HTML;
            const type = parseMediaType(contentType)?.mediaType ?? MIME.HTML;
            const htmlDoc = new DOMParser().parseFromString(text, getSafeDOMParserMimeType(type));

            if (!htmlDoc.head) {
              stashOPDSReturnTarget(searchParams);
              router.back();
              throw new Error(`Failed to load OPDS feed: ${res.status} ${res.statusText}`);
            }

            const link = Array.from(htmlDoc.head.querySelectorAll('link')).find((link) =>
              isOPDSCatalog(link.getAttribute('type') ?? ''),
            );

            if (!link) {
              stashOPDSReturnTarget(searchParams);
              router.back();
              throw new Error('Document has no link to OPDS feeds');
            }

            const href = link.getAttribute('href')?.trim();
            if (!href) {
              throw new Error(_('OPDS discovery link has no href'));
            }
            const resolvedURL = resolveSafeHttpURL(href, responseURL);
            if (!resolvedURL) {
              throw new Error(_('Invalid OPDS URL'));
            }
            if (depth >= MAX_DISCOVERY_DEPTH || visited.has(resolvedURL)) {
              throw new Error(_('Too many OPDS feed redirects'));
            }
            visited.add(resolvedURL);
            await loadOPDS(resolvedURL, {
              skipHistory,
              isSearch,
              depth: depth + 1,
              visited,
            });
            return;
          }
        } else {
          // Defense-in-depth: a non-feed response (e.g. an image returned for a
          // link that isn't actually a feed) is neither XML nor JSON. Surface a
          // clear message instead of letting a raw JSON.parse SyntaxError leak
          // into the error view (readest issue #4599).
          let feed;
          try {
            feed = JSON.parse(text);
          } catch {
            throw new Error(_('Content is neither valid XML nor JSON'));
          }
          if (!isValidOPDSJsonFeed(feed)) {
            throw new Error(_('Invalid OPDS feed format'));
          }
          const newState = {
            feed,
            baseURL: responseURL,
            currentURL: safeUrl,
            startURL: currentStartURL || responseURL,
          };
          setState(newState);
          setViewMode('feed');
          setSelectedPublication(null);

          if (!skipHistory) {
            addToHistory(safeUrl, newState, 'feed', null);
          }
        }
      } catch (e) {
        console.error(e);
        setError(e as Error);
        setViewMode('error');
      } finally {
        if (depth === 0) {
          loadingOPDSRef.current = false;
        }
      }
    },
    [_, router, quickSearch, addToHistory],
  );

  useEffect(() => {
    const url = catalogUrl;
    if (url && !isNavigatingHistoryRef.current) {
      const loadKey = `${catalogId}::${url}`;
      // Skip if this effect re-fires for an unrelated `settings` change
      // (zustand re-renders propagate here through the dep array). The
      // first run for a given (id,url) is the only one that should issue
      // a fetch and reset viewMode.
      if (lastLoadedKeyRef.current === loadKey) {
        return;
      }
      const catalog = settings.opdsCatalogs?.find((cat) => cat.id === catalogId);
      const { username, password } = catalog || {};
      if (username || password) {
        usernameRef.current = username;
        passwordRef.current = password;
      } else {
        usernameRef.current = null;
        passwordRef.current = null;
      }
      customHeadersRef.current = normalizeCustomHeaders(catalog?.customHeaders);
      // An ad-hoc URL opened without a saved catalog accepts self-signed
      // certificates for its own origin only; a saved catalog's choice covers its own origin only.
      certOwnerRef.current = catalog ?? { url };
      catalogOriginUrlRef.current = catalog?.url || url;
      if (libraryLoaded) {
        lastLoadedKeyRef.current = loadKey;
        loadOPDS(url);
      }
    } else if (isNavigatingHistoryRef.current) {
      isNavigatingHistoryRef.current = false;
    } else {
      setViewMode('error');
      setError(new Error('No OPDS URL provided'));
    }
  }, [catalogUrl, catalogId, settings, libraryLoaded, loadOPDS]);

  const handleNavigate = useCallback(
    (url: string, isSearch = false) => {
      const newURL = new URL(window.location.href);
      newURL.searchParams.set('url', url);
      window.history.pushState({}, '', newURL.toString());
      loadOPDS(url, { isSearch });
    },
    [loadOPDS],
  );

  const hasSearch = useMemo(() => {
    return Array.isArray(state.feed?.links) && !!state.feed.links.find(isSearchLink);
  }, [state.feed]);

  const handleGoStart = useCallback(() => {
    if (startURLRef.current) {
      handleNavigate(startURLRef.current);
    }
    searchTermRef.current = '';
  }, [startURLRef, handleNavigate]);

  const handleSearch = useCallback(
    (queryTerm: string) => {
      if (!state.feed) return;

      searchTermRef.current = queryTerm;

      const searchLink = Array.isArray(state.feed.links)
        ? state.feed.links.find(isSearchLink)
        : undefined;
      if (searchLink && searchLink.href) {
        const searchURL = resolveURL(searchLink.href, state.baseURL);
        if (searchLink.type === MIME.OPENSEARCH) {
          handleNavigate(searchURL, true);
        } else if (searchLink.type === MIME.OPDS2) {
          // OPDS 2.0 JSON: href is an RFC 6570 URI template (e.g.
          // `/search{?query}`). Expand it with the typed term BEFORE resolving
          // against the base URL — resolveURL would otherwise mangle the
          // `{?query}` template braces and drop the query.
          const expandedHref = expandOPDSSearchTemplate(searchLink.href, queryTerm);
          handleNavigate(resolveURL(expandedHref, state.baseURL), true);
        } else if (searchLink.type === MIME.ATOM) {
          const search: OPDSSearch = {
            metadata: {
              title: _('Search'),
              description: state.feed.metadata?.title
                ? _('Search in {{title}}', { title: state.feed.metadata.title })
                : undefined,
            },
            params: [
              {
                name: 'searchTerms',
                required: true,
              },
            ],
            search: (map: Map<string | undefined, Map<string, string>>) => {
              const defaultParams = map.get(undefined);
              const searchTerms = defaultParams?.get('searchTerms') || '';
              const decodedURL = decodeURIComponent(searchURL);
              return decodedURL.replace('{searchTerms}', encodeURIComponent(searchTerms));
            },
          };
          const newState: OPDSState = {
            feed: state.feed,
            search,
            baseURL: state.baseURL,
            currentURL: state.currentURL,
            startURL: state.startURL,
          };
          setState(newState);
          setSelectedPublication(null);
          setViewMode('search');
          addToHistory(state.currentURL, newState, 'search', null);
        }
      }
    },
    [_, state, handleNavigate, addToHistory],
  );

  const basePublication =
    selectedPublication && state.feed
      ? state.feed.groups?.[selectedPublication.groupIndex]?.publications?.[
          selectedPublication.itemIndex
        ] || state.feed.publications?.[selectedPublication.itemIndex]
      : state.publication;

  const fetchPublicationDocument = useCallback(
    async (url: string): Promise<OPDSPublication | null> => {
      try {
        const safeUrl = resolveSafeHttpURL(url);
        if (!safeUrl) return null;
        const useProxy = isWebAppPlatform();
        const originUrl = catalogOriginUrlRef.current || startURLRef.current;
        const sameOrigin = !originUrl || isSameOriginAsCatalog(safeUrl, originUrl);
        const username = sameOrigin ? usernameRef.current || '' : '';
        const password = sameOrigin ? passwordRef.current || '' : '';
        const customHeaders = sameOrigin ? customHeadersRef.current : {};
        const res = await fetchWithAuth(
          safeUrl,
          username,
          password,
          useProxy,
          {},
          customHeaders,
          allowsSelfSignedCertAt(certOwnerRef.current, safeUrl),
        );
        if (!res.ok) return null;
        const text = await res.text();
        return parsePublicationDocument(text, unwrapProxiedResponseURL(res.url, safeUrl));
      } catch (e) {
        console.warn('Failed to load OPDS publication document:', e);
        return null;
      }
    },
    [],
  );

  // When a publication is listed in summary form but advertises a `rel="self"`
  // link to its full document, dereference it and show the richer metadata
  // (description, publisher, subjects, language) — readest issue #4749, matching
  // what Thorium does. The summary renders immediately and is upgraded in place
  // once the document loads; `source` ties the resolved record to the exact
  // base publication it enriches so a stale fetch can't bleed into the next one.
  const [detailPublication, setDetailPublication] = useState<{
    source: OPDSPublication;
    resolved: OPDSPublication;
  } | null>(null);

  useEffect(() => {
    // Only enrich feed-selected summaries; a directly-loaded entry document
    // (state.publication, no selection) is already the full record.
    const detailLink =
      selectedPublication && basePublication
        ? getPublicationDetailHref(basePublication)
        : undefined;
    if (!basePublication || !detailLink) {
      setDetailPublication(null);
      return;
    }
    let cancelled = false;
    const url = resolveURL(detailLink.href, state.baseURL);
    void fetchPublicationDocument(url).then((resolved) => {
      if (!cancelled && resolved) {
        setDetailPublication({ source: basePublication, resolved });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedPublication, basePublication, state.baseURL, fetchPublicationDocument]);

  const publication = useMemo(() => {
    if (!basePublication || detailPublication?.source !== basePublication) return basePublication;
    const { resolved } = detailPublication;
    // Prefer the full document's metadata; keep the feed's links/cover when the
    // document omits them so downloads and the cover never regress.
    return {
      metadata: resolved.metadata,
      links: resolved.links?.length ? resolved.links : basePublication.links,
      images: resolved.images?.length ? resolved.images : basePublication.images,
    };
  }, [basePublication, detailPublication]);

  const publicationCoverHref = publication ? getOPDSCoverHref(publication) : undefined;

  // A queue keeps the credentials of the catalog that supplied its links
  // even if the browser moves to another catalog while it is running.
  const getDownloadCredentials = useCallback(
    () => ({
      username: usernameRef.current || '',
      password: passwordRef.current || '',
      customHeaders: customHeadersRef.current,
      certOwner: certOwnerRef.current,
      originUrl: catalogOriginUrlRef.current || startURLRef.current || undefined,
    }),
    [],
  );

  const handleDownload = useCallback(
    async (
      href: string,
      type?: string,
      onProgress?: (progress: { progress: number; total: number }) => void,
      downloadPublication = publication,
      credentials = getDownloadCredentials(),
    ) => {
      if (!appService || !libraryLoaded) return;
      try {
        const url = resolveSafeHttpURL(href, state.baseURL);
        if (!url) {
          throw new Error(_('Invalid OPDS URL'));
        }
        const parsed = parseMediaType(type);
        if (parsed?.mediaType === MIME.HTML) {
          if (isWebAppPlatform()) {
            window.open(url, '_blank', 'noopener,noreferrer');
          } else {
            await openUrl(url);
          }
          return;
        } else {
          const parsedUrl = new URL(url);
          const hasEmbeddedCreds = Boolean(parsedUrl.username || parsedUrl.password);
          if (hasEmbeddedCreds) {
            parsedUrl.username = '';
            parsedUrl.password = '';
          }
          const cleanUrl = parsedUrl.toString();

          const { username, password, customHeaders, certOwner, originUrl } = credentials;
          const sameOrigin = !originUrl || isSameOriginAsCatalog(cleanUrl, originUrl);
          const scopedUsername = sameOrigin ? username : '';
          const scopedPassword = sameOrigin ? password : '';
          const scopedCustomHeaders = sameOrigin ? customHeaders : {};
          const useProxy = needsProxy(cleanUrl);
          const downloadUrl = useProxy
            ? getProxiedURL(cleanUrl, true, scopedCustomHeaders)
            : cleanUrl;
          const headers: Record<string, string> = {
            'User-Agent': READEST_OPDS_USER_AGENT,
            Accept: '*/*',
            ...(!useProxy ? scopedCustomHeaders : {}),
          };
          if (scopedUsername || scopedPassword || hasEmbeddedCreds) {
            const authHeader = await probeAuth(
              url,
              scopedUsername,
              scopedPassword,
              useProxy,
              scopedCustomHeaders,
              allowsSelfSignedCertAt(certOwner, cleanUrl),
            );
            if (authHeader) {
              headers['Authorization'] = authHeader;
            }
          }

          const rawPathname = new URL(cleanUrl).pathname;
          let pathname: string;
          try {
            pathname = decodeURIComponent(rawPathname);
          } catch {
            pathname = rawPathname;
          }
          const ext = getFileExtFromMimeType(parsed?.mediaType) || getFileExtFromPath(pathname);
          const tempDir = `opds-dl-${uniqueId()}`;
          const stagingDir = `${tempDir}/staging`;
          const filename =
            sanitizeDownloadFilename(pathname, ext) ||
            sanitizeDownloadFilename(
              downloadPublication
                ? getOPDSLocalizedText(downloadPublication.metadata.title)
                : undefined,
              ext,
            ) ||
            (ext ? `book.${ext}` : 'book');

          try {
            await appService.createDir(stagingDir, 'Cache', true);
            let dstFilePath = await appService.resolveFilePath(
              `${stagingDir}/${filename}`,
              'Cache',
            );
            console.log('Downloading to:', cleanUrl, dstFilePath);

            const responseHeaders = await downloadFile({
              appService,
              dst: dstFilePath,
              cfp: '',
              url: downloadUrl,
              headers,
              singleThreaded: true,
              skipSslVerification: allowsSelfSignedCertAt(certOwner, cleanUrl),
              onProgress,
            });
            const probedFilename = sanitizeDownloadFilename(
              await probeFilename(responseHeaders),
              ext,
            );
            if (probedFilename && probedFilename !== filename) {
              const importDir = `${tempDir}/import`;
              await appService.createDir(importDir, 'Cache', true);
              const newFilePath = await appService.resolveFilePath(
                `${importDir}/${probedFilename}`,
                'Cache',
              );
              await appService.copyFile(dstFilePath, 'None', newFilePath, 'None');
              await appService.deleteFile(dstFilePath, 'None');
              console.log('Renamed downloaded file to:', newFilePath);
              dstFilePath = newFilePath;
            }

            const { library, setLibrary } = useLibraryStore.getState();
            try {
              const book = await appService.importBook(dstFilePath, library);
              const publicationCoverHref =
                downloadPublication && getOPDSCoverHref(downloadPublication);
              recordFlow({
                connector: 'opds',
                direction: 'pull',
                kind: 'books',
                bookTitle: book?.title,
                count: book ? 1 : 0,
              });
              // The catalog's curated metadata wins over the file's embedded
              // record (#5270) — applied before the cloud upload is queued so
              // peers get the same fields. `publication` already carries the
              // detail-document merge (#4749), so this is the fullest record.
              if (book && downloadPublication) {
                applyOPDSMetadata(book, getOPDSBookMetadata(downloadPublication));
              }
              // The catalog's own artwork wins over the one embedded in the file
              // (#5270) — applied before the cloud upload is queued so peers get
              // the same cover. Best effort: never fail the import over it.
              if (book && publicationCoverHref) {
                try {
                  await applyOPDSCover({
                    appService,
                    book,
                    coverUrl: resolveURL(publicationCoverHref, state.baseURL),
                    catalogUrl: originUrl,
                    username,
                    password,
                    customHeaders,
                    allowSelfSignedCert: allowsSelfSignedCertAt(
                      certOwner,
                      resolveURL(publicationCoverHref, state.baseURL),
                    ),
                  });
                } catch (coverError) {
                  console.warn('OPDS: failed to apply the feed cover:', coverError);
                }
              }
              // A BookOrbit entry that offers both formats is one book: importing
              // the ebook is enough to know what the narration is, so pair them
              // outright rather than sending the user to the wizard (#6224).
              if (book && downloadPublication) {
                const audioHrefs = pickAudioLinks(downloadPublication.links ?? [])
                  .map((link) => resolveURL(link.href ?? '', state.baseURL))
                  .filter(Boolean);
                const native = matchBookOrbitAudiobook(
                  audioHrefs,
                  settings.bookorbit ?? { serverUrl: '', password: '' },
                );
                if (native) {
                  void autoPairBookOrbitAudiobook({
                    book,
                    bookId: native.bookId,
                    loadManifest: (id) =>
                      new BookOrbitClient(
                        {
                          serverUrl: settings.bookorbit!.serverUrl,
                          username: settings.bookorbit!.username,
                          password: settings.bookorbit!.password,
                          apiKey: settings.bookorbit!.apiKey,
                          customHeaders: settings.bookorbit!.customHeaders,
                          allowSelfSignedCert: allowsSelfSignedCert(settings.bookorbit!),
                        },
                        { onTokensUpdated: () => {} },
                      ).getManifest(id),
                    loadTocChapterIds: (target) => loadEbookChapterIds(appService, target),
                    appService,
                    settings,
                  });
                }
              }
              if (book && catalogSourceId) {
                try {
                  await upsertOPDSSourceMapping(appService, {
                    catalogId: catalogSourceId,
                    sourceUrl: cleanUrl,
                    bookHash: book.hash,
                  });
                  useOPDSVirtualLibraryStore
                    .getState()
                    .recordSourceMapping(catalogSourceId, cleanUrl, book.hash);
                  const entryId = downloadPublication
                    ? getEntryId(downloadPublication, state.baseURL)
                    : undefined;
                  if (entryId) {
                    await upsertOPDSEntryMapping(appService, {
                      catalogId: catalogSourceId,
                      entryId,
                      bookHash: book.hash,
                    });
                    useOPDSVirtualLibraryStore
                      .getState()
                      .recordEntryMapping(catalogSourceId, entryId, book.hash);
                  }
                } catch (sourceMapError) {
                  console.error('OPDS: failed to update source map:', sourceMapError);
                }
              }
              if (book) {
                queueOPDSBookUploads(!!user, useSettingsStore.getState().settings, [book]);
              }
              // importBook appended to the store's own array: hand back a new
              // one so useLibraryFileSync sees the import (#7464).
              setLibrary([...library]);
              await appService.saveLibraryBooks(library);
              return book;
            } catch (importError) {
              console.error('Import error:', importError);
              throw new ImportError(importError);
            }
          } finally {
            await appService.deleteDir(tempDir, 'Cache', true).catch(() => {});
          }
        }
      } catch (e) {
        console.error('Download error:', e);
        recordFlow({
          connector: 'opds',
          direction: 'pull',
          kind: 'books',
          error: e instanceof Error ? e.message : String(e),
        });
        throw e;
      }
    },
    [
      user,
      state.baseURL,
      appService,
      libraryLoaded,
      catalogSourceId,
      publication,
      getDownloadCredentials,
      settings.bookorbit,
    ],
  );

  const handleDownloadBatch: DownloadBatch = async (items, onProgress) => {
    const credentials = getDownloadCredentials();
    const failed: string[] = [];
    for (const [index, { publication, link }] of items.entries()) {
      const title = getOPDSLocalizedText(publication.metadata.title) || _('Untitled');
      try {
        const book = await handleDownload(
          link.href,
          link.type,
          undefined,
          publication,
          credentials,
        );
        if (!book) failed.push(title);
      } catch {
        failed.push(title);
      }
      onProgress(index + 1);
    }
    return failed;
  };

  const handleStream = useCallback(
    async (href: string, count: number, title: string, author: string) => {
      if (!appService || !libraryLoaded) return;
      try {
        const url = resolveURL(href, state.baseURL);
        const psePath = buildPseStreamFileName({ url, catalogId, count, title, author });
        const { library, setLibrary } = useLibraryStore.getState();
        const book = await appService.importBook(psePath, library, { transient: true });
        if (book) {
          setLibrary(library);
          navigateToReader(router, [book.hash]);
        }
      } catch (e) {
        console.error('Stream error:', e);
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: _('Failed to start stream') + `:\n${e instanceof Error ? e.message : e}`,
        });
      }
    },
    [state.baseURL, catalogId, appService, libraryLoaded, router, _],
  );

  // Audio entries are played from the catalog, never imported (#6224): the
  // stub carries the acquisition links as its identity, the way an ABS stub
  // carries `abs://<serverId>/<itemId>`.
  const handlePlayAudio = useCallback(
    async (tracks: OpdsAudioTrackLink[], title: string, author: string) => {
      if (!appService || !libraryLoaded) return;
      try {
        const resolved = tracks.map((track) => ({
          ...track,
          href: resolveURL(track.href, state.baseURL),
        }));
        // When the catalog being browsed IS the BookOrbit configured for sync,
        // its audiobook API serves the same book with chapters, byte ranges and
        // a shared listening position — none of which OPDS can express (#6224).
        const native = matchBookOrbitAudiobook(
          resolved.map((track) => track.href),
          settings.bookorbit ?? { serverUrl: '', password: '' },
        );
        const filePath = native
          ? makeBookOrbitAudioFilePath(native.bookId)
          : makeOpdsAudioFilePath({ catalogId, title, author, tracks: resolved });
        const { library, setLibrary } = useLibraryStore.getState();
        // Hashed over the book's identity, not the whole filePath: that string
        // also carries the title and author, so a catalog correcting either one
        // would hash to a new row and strand the listening progress on the old
        // one. The BookOrbit path is already just `bookorbit://<id>`.
        const hash = md5(native ? filePath : opdsAudioIdentity(catalogId, resolved));
        const now = Date.now();
        const existing = library.find((b) => b.hash === hash);
        if (!existing) {
          const stub: Book = {
            hash,
            format: native ? 'BOOKORBIT' : 'OPDSAUDIO',
            filePath,
            title,
            author,
            sourceTitle: title,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          };
          // An audio stub has no file to extract artwork from, so the entry's
          // own cover is the only one it will ever have — without it the
          // player and the media session fall back to a placeholder. Best
          // effort, exactly like the download path (#5270).
          if (publicationCoverHref) {
            try {
              await applyOPDSCover({
                appService,
                book: stub,
                coverUrl: resolveURL(publicationCoverHref, state.baseURL),
                catalogUrl: catalogOriginUrlRef.current || startURLRef.current || undefined,
                username: usernameRef.current || '',
                password: passwordRef.current || '',
                customHeaders: customHeadersRef.current,
                allowSelfSignedCert: allowsSelfSignedCertAt(
                  certOwnerRef.current,
                  resolveURL(publicationCoverHref, state.baseURL),
                ),
              });
            } catch (coverError) {
              console.warn('OPDS: failed to apply the feed cover:', coverError);
            }
          }
          const newLibrary = [stub, ...library];
          setLibrary(newLibrary);
          await appService.saveLibraryBooks(newLibrary);
        }
        router.push(`/player?id=${hash}`);
      } catch (e) {
        console.error('Play error:', e);
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: _('Failed to start playback') + `:\n${e instanceof Error ? e.message : e}`,
        });
      }
    },
    [
      state.baseURL,
      catalogId,
      appService,
      libraryLoaded,
      router,
      publicationCoverHref,
      settings.bookorbit,
      _,
    ],
  );

  const handleGenerateCachedImageUrl = useCallback(
    async (url: string, cacheVersion?: string) => {
      if (!appService) {
        throw new Error('App service unavailable');
      }
      const originUrl = catalogOriginUrlRef.current || startURLRef.current || undefined;
      return fetchCachedOPDSImageUrl({
        appService,
        url,
        cacheVersion,
        catalogId: catalogSourceId || undefined,
        catalogUrl: originUrl,
        username: usernameRef.current || '',
        password: passwordRef.current || '',
        customHeaders: customHeadersRef.current,
        allowSelfSignedCert: allowsSelfSignedCertAt(certOwnerRef.current, url),
      });
    },
    [appService, catalogSourceId],
  );

  const handleBack = useCallback(() => {
    if (historyIndex > 0) {
      const newIndex = historyIndex - 1;
      const entry = history[newIndex];
      if (!entry) return;

      isNavigatingHistoryRef.current = true;
      setHistoryIndex(newIndex);
      setState(entry.state);
      setViewMode(entry.viewMode);
      setSelectedPublication(entry.selectedPublication);

      const newURL = new URL(window.location.href);
      newURL.searchParams.set('url', entry.url);
      // Strip the publication marker when stepping back to a non-publication
      // view, otherwise a later remount (from Reader → webview back) would
      // think we should restore a stale detail view that no longer matches.
      if (!entry.selectedPublication) {
        newURL.searchParams.delete('pub');
      } else {
        newURL.searchParams.set(
          'pub',
          `${entry.selectedPublication.groupIndex}:${entry.selectedPublication.itemIndex}`,
        );
      }
      window.history.replaceState({}, '', newURL.toString());
    }
  }, [history, historyIndex]);

  const handleForward = useCallback(() => {
    if (historyIndex < history.length - 1) {
      const newIndex = historyIndex + 1;
      const entry = history[newIndex];
      if (!entry) return;

      isNavigatingHistoryRef.current = true;
      setHistoryIndex(newIndex);
      setState(entry.state);
      setViewMode(entry.viewMode);
      setSelectedPublication(entry.selectedPublication);

      const newURL = new URL(window.location.href);
      newURL.searchParams.set('url', entry.url);
      // Keep the URL pub marker in sync with the entry we're forwarding to,
      // mirroring handleBack so mount-restore stays correct.
      if (!entry.selectedPublication) {
        newURL.searchParams.delete('pub');
      } else {
        newURL.searchParams.set(
          'pub',
          `${entry.selectedPublication.groupIndex}:${entry.selectedPublication.itemIndex}`,
        );
      }
      window.history.replaceState({}, '', newURL.toString());
    }
  }, [history, historyIndex]);

  const handlePublicationSelect = useCallback(
    (groupIndex: number, itemIndex: number, options: { skipUrlPush?: boolean } = {}) => {
      setSelectedPublication({ groupIndex, itemIndex });
      setViewMode('publication');

      // Add this publication view to history
      setHistory((prev) => {
        const currentEntry = prev[historyIndexRef.current];
        if (!currentEntry) return prev;

        const newEntry: HistoryEntry = {
          url: currentEntry.url,
          state: currentEntry.state,
          viewMode: 'publication',
          selectedPublication: { groupIndex, itemIndex },
        };

        return [...prev.slice(0, historyIndexRef.current + 1), newEntry];
      });
      setHistoryIndex((prev) => prev + 1);

      // Reflect the open publication in the browser URL so a later
      // router.push('/reader') leaves a recoverable entry behind us in the
      // webview history. When Android Back returns here from the reader,
      // /opds remounts with `pub=<gi>:<ii>` and the mount-restore effect
      // below puts us straight back on the detail view instead of dropping
      // the user on the bare feed list. Skip when called from the restore
      // path itself (URL already carries the param) to avoid stacking a
      // duplicate history entry.
      if (!options.skipUrlPush) {
        const newURL = new URL(window.location.href);
        newURL.searchParams.set('pub', `${groupIndex}:${itemIndex}`);
        window.history.pushState({}, '', newURL.toString());
      }
    },
    [],
  );

  // Mount-time restore: when /opds remounts with `?pub=<gi>:<ii>` in the
  // URL (typically because the user pressed Android Back inside the Reader
  // they had launched from a publication detail), wait for the feed to
  // finish loading then jump straight back to that detail view. Without
  // this, the user would be dropped on the book list and lose their place,
  // and the back-key hook would treat the catalog root as already at the
  // bottom of in-page history.
  useEffect(() => {
    if (didRestorePubRef.current) return;
    if (!initialPubMarkerRef.current) return;
    if (viewMode !== 'feed' || !state.feed) return;

    const [giStr, iiStr] = initialPubMarkerRef.current.split(':');
    const groupIndex = Number(giStr);
    const itemIndex = Number(iiStr);
    if (Number.isNaN(groupIndex) || Number.isNaN(itemIndex)) {
      didRestorePubRef.current = true;
      return;
    }

    const pub =
      state.feed.groups?.[groupIndex]?.publications?.[itemIndex] ||
      state.feed.publications?.[itemIndex];
    if (!pub) {
      // Feed shape no longer matches the stale marker — drop the URL flag
      // so subsequent in-page navigation doesn't keep trying to restore.
      didRestorePubRef.current = true;
      const cleaned = new URL(window.location.href);
      cleaned.searchParams.delete('pub');
      window.history.replaceState({}, '', cleaned.toString());
      return;
    }

    didRestorePubRef.current = true;
    handlePublicationSelect(groupIndex, itemIndex, { skipUrlPush: true });
  }, [viewMode, state.feed, handlePublicationSelect]);

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < history.length - 1;

  // Android Back / Esc inside the OPDS browser: step back through the
  // browser's own in-page history first (drilled into a sub-feed, opened a
  // publication detail, ran a search). Only when we're already at the root
  // of *this* catalog (no internal history to pop) do we close the browser
  // and return to /library — with `?opds=true` so the standalone OPDS
  // catalogs dialog re-opens, matching where the user came from.
  //
  // Without this hook, Android Back falls through to the webview's default
  // history-back, which racing with React's unmount of /library makes the
  // OPDS catalogs dialog disappear before /library re-mounts, so the user
  // perceives two Back presses to dismiss "the whole OPDS page". The
  // CatalogDialog rendered on /library also acquires its own
  // `native-key-down` listener while mounted, and once /opds takes over
  // there's nothing here to consume Back in its place — this hook fills
  // that gap.
  //
  // `useKeyDownActions` registers `handleKeyDown` once with a stale
  // `onCancel` closure (its useEffect deps don't include onCancel), so we
  // route through a ref that always points at the latest handler. Without
  // this indirection the hook would forever see the first render's
  // `canGoBack=false` and skip straight to closing the browser even after
  // the user drilled into a sub-feed.
  const backOrCloseRef = useRef<() => void>(() => {});
  backOrCloseRef.current = () => {
    if (historyIndexRef.current > 0) {
      handleBack();
    } else {
      stashOPDSReturnTarget(searchParams);
      closeOPDSBrowser(router, searchParams);
    }
  };
  useKeyDownActions({
    onCancel: () => backOrCloseRef.current(),
  });

  const [existingBookForPublication, setExistingBookForPublication] = useState<Book | null>(null);

  useEffect(() => {
    let cancelled = false;

    const metadataMatch = libraryLoaded
      ? findExistingBookForPublication(publication, library)
      : null;
    setExistingBookForPublication(metadataMatch);

    const sourceUrls = (publication?.links ?? [])
      .filter((link) => {
        const rels = Array.isArray(link.rel)
          ? link.rel
          : (link.rel ?? '').split(/\s+/).filter(Boolean);
        return link.href && rels.some((rel) => rel.startsWith(REL.ACQ));
      })
      .map((link) => resolveURL(link.href!, state.baseURL));

    const catalogSourceIds = [
      ...new Set([catalog?.contentId, catalogId, catalogUrl].filter(Boolean) as string[]),
    ];

    if (libraryLoaded && appService && catalogSourceIds.length > 0 && sourceUrls.length > 0) {
      void (async () => {
        for (const sourceCatalogId of catalogSourceIds) {
          const book = await findBookByOPDSSources(appService, {
            catalogId: sourceCatalogId,
            sourceUrls,
            library,
          });
          if (cancelled) return;
          if (book) {
            setExistingBookForPublication(book);
            return;
          }
        }
      })().catch((error) => {
        // Best-effort lookup: if the source-map database is corrupt or
        // unavailable (web OPFS), skip the "Open & Read" badge rather
        // than emit an unhandled rejection on every page view.
        console.warn('OPDS: source map lookup failed:', error);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [
    appService,
    catalog?.contentId,
    catalogId,
    catalogUrl,
    publication,
    state.baseURL,
    library,
    libraryLoaded,
  ]);

  const handleOpenAddCatalog = useCallback(() => {
    const defaultName =
      state.feed?.metadata?.title || state.search?.metadata?.title || _('New Catalog');
    const prefix = catalog?.name ? `${catalog.name} - ` : '';
    setNewCatalogName(`${prefix}${defaultName}`);
    setShowAddCatalog(true);
  }, [state.feed, state.search, catalog, _]);

  const handleConfirmAddCatalog = useCallback(() => {
    if (!newCatalogName.trim()) return;

    if (useCustomOPDSStore.getState().findByUrl(state.currentURL)) {
      eventDispatcher.dispatch('toast', {
        type: 'info',
        message: _('Catalog already in My Catalogs'),
        timeout: 2500,
      });
      setShowAddCatalog(false);
      return;
    }

    const originUrl = catalogOriginUrlRef.current || startURLRef.current || undefined;
    const sameOrigin = !originUrl || isSameOriginAsCatalog(state.currentURL, originUrl);
    useCustomOPDSStore.getState().addCatalog({
      id: Date.now().toString(),
      name: newCatalogName.trim(),
      url: state.currentURL,
      username: sameOrigin ? usernameRef.current || undefined : undefined,
      password: sameOrigin ? passwordRef.current || undefined : undefined,
      customHeaders: sameOrigin ? customHeadersRef.current : undefined,
      autoDownload: catalog?.autoDownload || false,
      allowSelfSignedCert: sameOrigin ? allowsSelfSignedCert(certOwnerRef.current) : false,
    });

    useCustomOPDSStore.getState().saveCustomOPDSCatalogs(envConfig);

    eventDispatcher.dispatch('toast', {
      type: 'success',
      message: _('Catalog added successfully'),
      timeout: 2500,
    });

    setShowAddCatalog(false);
  }, [newCatalogName, state.currentURL, catalog, envConfig, _]);

  const isWebPwa = appService?.appPlatform === 'web' && appService.hasSafeAreaInset;
  const listView = settings.opdsViewMode === 'list';
  const handleToggleListView = () =>
    saveSysSettings(envConfig, 'opdsViewMode', listView ? 'grid' : 'list');

  return (
    <div
      className={clsx(
        'bg-base-100 flex h-screen select-none flex-col',
        appService?.hasRoundedWindow && isRoundedWindow && 'window-border rounded-window',
      )}
    >
      <div
        className={clsx('top-0 z-40 w-full', isWebPwa ? 'bg-base-100 sticky' : 'relative')}
        style={{
          paddingTop: `${safeAreaInsets?.top || 0}px`,
          // Clear iPhone Duo's side status strip (#6307).
          ...getHorizontalInsetStyle(safeAreaInsets, isIPhoneDuo),
        }}
      >
        <Navigation
          searchTerm={searchTermRef.current}
          onBack={handleBack}
          onForward={handleForward}
          onGoStart={handleGoStart}
          onSearch={handleSearch}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          hasSearch={hasSearch}
          feed={state.feed}
          baseURL={state.baseURL}
          resolveURL={resolveURL}
          onNavigate={handleNavigate}
          onAddCatalog={handleOpenAddCatalog}
          listView={viewMode === 'feed' ? listView : undefined}
          onToggleListView={handleToggleListView}
        />
      </div>
      <main className='flex-1 overflow-auto'>
        {viewMode === 'loading' && (
          <div className='flex h-full items-center justify-center'>
            <div className='text-center'>
              <div className='loading loading-spinner loading-lg mb-4'></div>
              <h1 className='text-base font-semibold'>{_('Loading...')}</h1>
            </div>
          </div>
        )}

        {viewMode === 'error' && (
          <div className='flex h-full items-center justify-center'>
            <div className='max-w-md text-center'>
              <h1 className='text-error mb-4 text-xl font-bold'>{_('Cannot Load Page')}</h1>
              <p className='text-base-content/70 mb-4'>
                {error?.message || _('An error occurred')}
              </p>
              <button className='btn btn-primary' onClick={() => window.location.reload()}>
                {_('Reload Page')}
              </button>
            </div>
          </div>
        )}

        {viewMode === 'feed' && state.feed && (
          <FeedView
            feed={state.feed}
            baseURL={state.baseURL}
            onNavigate={handleNavigate}
            onPublicationSelect={handlePublicationSelect}
            resolveURL={resolveURL}
            onGenerateCachedImageUrl={handleGenerateCachedImageUrl}
            isOPDSCatalog={isOPDSCatalog}
            onAddCatalog={handleOpenAddCatalog}
            scrollKey={state.currentURL}
            onDownloadBatch={appService && libraryLoaded ? handleDownloadBatch : undefined}
            listView={listView}
          />
        )}

        {viewMode === 'publication' && publication && (
          <PublicationView
            publication={publication}
            baseURL={state.baseURL}
            existingBook={existingBookForPublication}
            onDownload={handleDownload}
            onStream={handleStream}
            onPlayAudio={handlePlayAudio}
            resolveURL={resolveURL}
            onNavigate={handleNavigate}
            onGenerateCachedImageUrl={handleGenerateCachedImageUrl}
          />
        )}

        {viewMode === 'search' && state.search && (
          <SearchView
            search={state.search}
            baseURL={state.baseURL}
            onNavigate={handleNavigate}
            resolveURL={resolveURL}
          />
        )}
      </main>

      <Dialog
        isOpen={showAddCatalog}
        title={_('Add to My Catalogs')}
        onClose={() => setShowAddCatalog(false)}
        boxClassName='sm:max-w-md sm:h-auto'
        contentClassName='px-6! py-4!'
      >
        <div className='flex flex-col gap-4 pt-2'>
          <div className='flex flex-col'>
            <label
              htmlFor={catalogNameId}
              className='flex select-none items-center justify-between px-1 py-2'
            >
              <span className='text-sm font-medium text-sm'>{_('Catalog Name')}</span>
            </label>
            <input
              id={catalogNameId}
              type='text'
              value={newCatalogName}
              onChange={(e) => setNewCatalogName(e.target.value)}
              className='input eink-bordered w-full'
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newCatalogName.trim()) {
                  e.preventDefault();
                  handleConfirmAddCatalog();
                }
              }}
            />
          </div>
          <div className='mt-2 flex justify-end gap-2'>
            <button className='btn btn-ghost btn-sm' onClick={() => setShowAddCatalog(false)}>
              {_('Cancel')}
            </button>
            <button
              className='btn btn-primary btn-sm'
              onClick={handleConfirmAddCatalog}
              disabled={!newCatalogName.trim()}
            >
              {_('Save')}
            </button>
          </div>
        </div>
      </Dialog>

      <Toast />
    </div>
  );
}
