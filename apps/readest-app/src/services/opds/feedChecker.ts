import { getFeed, isOPDSCatalog } from 'foliate-js/opds.js';
import type {
  OPDSAcquisitionLink,
  OPDSBaseLink,
  OPDSCatalog,
  OPDSFeed,
  OPDSGenericLink,
  OPDSNavigationItem,
  OPDSPublication,
  OPDSStreamLink,
} from '@/types/opds';
import { REL } from '@/types/opds';
import { isWebAppPlatform } from '@/services/environment';
import { fetchWithAuth } from '@/app/opds/utils/opdsReq';
import { looksLikeXMLContent, parseOPDSXML } from '@/app/opds/utils/opdsUtils';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { allowsSelfSignedCertAt } from '@/utils/tls';
import { getOPDSCoverHref } from './cover';
import { classifyAcquisitionLink, pickPreferredLink } from './formats';
import { getOPDSBookMetadata, getOPDSLocalizedText } from './metadata';
import type { OPDSSubscriptionState, PendingItem } from './types';
import { MAX_CRAWL_DEPTH, MAX_FEEDS_PER_CRAWL, MAX_PAGES_PER_FEED } from './types';
import { getLinkRels, isSameOriginAsCatalog, resolveSafeHttpURL } from './virtualBook';

export { getLinkRels, isSameOriginAsCatalog, resolveSafeHttpURL };

const SORT_NEW_REL = 'http://opds-spec.org/sort/new';
const DEFAULT_FEED_TIMEOUT_MS = 30_000;

// Title keywords that strongly indicate a "by newest" / "recently added"
// navigation entry.
const NEWNESS_TITLE_RE =
  /\b(newest|new\s+(?:books|titles|releases?|additions?)|recently\s+added|recent|latest|most\s+recent|by\s+date)\b/i;

// Href hints for catalogs that don't expose rel or human-readable titles.
const NEWNESS_HREF_RE =
  /(?:sort_order=release_date|sort=(?:new|date|added|date_added|recent|release_date|release_date_desc)|\b(?:new[-_]?releases?|newest|recently[-_]?added|by[-_]?date)\b|\/new(?:[/?#]|$))/i;

// Acquisition rels safe for unattended download. Excludes buy / borrow /
// subscribe / sample (need user action) and indirect (link points to a
// landing document, not the file).
const SAFE_ACQ_RELS = [REL.ACQ, `${REL.ACQ}/open-access`];

type AnyAcqLink = OPDSAcquisitionLink | OPDSStreamLink | OPDSGenericLink;
type ValidAcqLink = OPDSAcquisitionLink & { href: string };

const coerceEntryId = (raw: unknown): string =>
  typeof raw === 'string'
    ? raw.trim()
    : typeof raw === 'number' && Number.isFinite(raw)
      ? String(raw)
      : '';

export function sanitizePublicationMetadata(pub: OPDSPublication): OPDSPublication {
  if (!pub?.metadata || typeof pub.metadata !== 'object') return pub;
  const meta = pub.metadata as Record<string, unknown>;
  const published = typeof meta['published'] === 'string' ? meta['published'] : undefined;
  const identifier = typeof meta['identifier'] === 'string' ? meta['identifier'] : undefined;
  const rawLang = meta['language'];
  const language = Array.isArray(rawLang)
    ? rawLang.filter((l): l is string => typeof l === 'string')
    : typeof rawLang === 'string'
      ? rawLang
      : undefined;
  if (
    published === meta['published'] &&
    identifier === meta['identifier'] &&
    language === rawLang
  ) {
    return pub;
  }
  return {
    ...pub,
    metadata: {
      ...pub.metadata,
      published,
      identifier,
      language,
    },
  };
}

export function normalizeResponseBaseURL(
  responseUrl: string,
  requestedUrl: string,
  finalUrlHeader?: string | null,
): string {
  if (finalUrlHeader) {
    const resolvedFinal = resolveSafeHttpURL(finalUrlHeader);
    if (resolvedFinal) return resolvedFinal;
  }
  if (!responseUrl) return requestedUrl;
  try {
    const parsed = new URL(responseUrl);
    if (parsed.pathname.endsWith('/opds/proxy')) {
      const inner = parsed.searchParams.get('url');
      if (inner) {
        return resolveSafeHttpURL(inner) ?? requestedUrl;
      }
    }
    return resolveSafeHttpURL(responseUrl) ?? requestedUrl;
  } catch {
    return requestedUrl;
  }
}

function sanitizeSafeAcquisitionLink(link: AnyAcqLink | null | undefined): ValidAcqLink | null {
  if (!link || typeof link !== 'object') return null;
  if (typeof link.href !== 'string' || !link.href.trim()) return null;
  if (
    link.properties &&
    typeof link.properties === 'object' &&
    Array.isArray(link.properties.indirectAcquisition) &&
    link.properties.indirectAcquisition.length > 0
  ) {
    return null;
  }
  const rels = getLinkRels(link.rel);
  if (!rels.some((r) => SAFE_ACQ_RELS.includes(r))) return null;

  const rawType = (link as { type?: unknown }).type;
  const rawTitle = (link as { title?: unknown }).title;
  const type = typeof rawType === 'string' ? rawType : undefined;
  const title = typeof rawTitle === 'string' ? rawTitle : undefined;
  if (type === rawType && title === rawTitle) {
    return link as ValidAcqLink;
  }
  return { ...(link as ValidAcqLink), type, title };
}

export function getAcquisitionLinks(pub: OPDSPublication): ValidAcqLink[] {
  if (!pub || typeof pub !== 'object' || !Array.isArray(pub.links)) return [];
  const valid: ValidAcqLink[] = [];
  for (const item of pub.links) {
    const safeLink = sanitizeSafeAcquisitionLink(item);
    if (!safeLink) continue;
    if (classifyAcquisitionLink(safeLink) !== 'unsupported') {
      valid.push(safeLink);
    }
  }
  return valid;
}

/**
 * Pick the best acquisition link on a publication for unattended download.
 *
 * 1. Filter to safe rels (acquisition / acquisition/open-access), drop
 *    indirect links — leaves entries we can fetch directly.
 * 2. Drop formats Readest cannot import — downloading them only to fail at
 *    import wastes the transfer and leaves a failed entry behind (#5583).
 * 3. Prefer open-access over plain acquisition.
 * 4. Within those, rank by format tier:
 *    Advanced EPUB / EPUB3 > EPUB > MOBI/AZW/AZW3 > PDF/CBZ > other.
 *    Ties resolve by feed order.
 *
 * Returns undefined when no usable link exists — the entry is skipped.
 */
export function getAcquisitionLink(pub: OPDSPublication): ValidAcqLink | undefined {
  const acqLinks = getAcquisitionLinks(pub);
  if (acqLinks.length === 0) return undefined;

  const openAccess = acqLinks.filter((link) =>
    getLinkRels(link.rel).includes(`${REL.ACQ}/open-access`),
  );
  const candidates = openAccess.length > 0 ? openAccess : acqLinks;

  return pickPreferredLink(candidates);
}

/**
 * Derive a stable entry ID from a publication.
 * Primary: Atom <id>. Fallback: resolved safe HTTP(S) acquisition URL.
 */
export function getEntryId(pub: OPDSPublication, baseURL: string): string | undefined {
  if (!pub || typeof pub !== 'object') return undefined;
  const meta = pub.metadata && typeof pub.metadata === 'object' ? pub.metadata : undefined;
  const id = coerceEntryId(meta?.id) || coerceEntryId(meta?.identifier);
  if (id) return id;
  const acqLink = getAcquisitionLink(pub);
  if (acqLink) return resolveSafeHttpURL(acqLink.href, baseURL) ?? undefined;
  return undefined;
}

/**
 * Extract the rel=next pagination URL from a feed.
 */
export function getNextPageUrl(feed: OPDSFeed): string | undefined {
  if (!feed || typeof feed !== 'object' || !Array.isArray(feed.links)) return undefined;
  const nextLink = feed.links.find(
    (link) =>
      link &&
      typeof link === 'object' &&
      typeof link.href === 'string' &&
      getLinkRels(link.rel).includes('next'),
  );
  return nextLink?.href;
}

/**
 * Collect new PendingItems from a feed, skipping entries already in knownIds
 * and de-duplicating entries that appear multiple times within the same feed
 * (e.g. listed under both feed.publications and a group).
 */
export function collectNewEntries(
  feed: OPDSFeed,
  knownIds: Set<string>,
  baseURL: string,
): PendingItem[] {
  const allPubs: OPDSPublication[] = [
    ...(Array.isArray(feed.publications) ? feed.publications : []),
    ...(Array.isArray(feed.groups)
      ? feed.groups.flatMap((g) => (Array.isArray(g?.publications) ? g.publications : []))
      : []),
  ];

  const items: PendingItem[] = [];
  const seenInBatch = new Set<string>();
  for (const pub of allPubs) {
    if (!pub || typeof pub !== 'object') continue;
    const entryId = getEntryId(pub, baseURL);
    if (!entryId) continue;
    if (knownIds.has(entryId)) continue;
    if (seenInBatch.has(entryId)) continue;

    const acqLink = getAcquisitionLink(pub);
    if (!acqLink) continue;
    if (!resolveSafeHttpURL(acqLink.href, baseURL)) continue;

    seenInBatch.add(entryId);
    const metadata = getOPDSBookMetadata(sanitizePublicationMetadata(pub));
    const rawUpdated =
      pub?.metadata?.updated ?? (pub?.metadata as { modified?: unknown } | undefined)?.modified;
    const updated = typeof rawUpdated === 'string' ? rawUpdated : undefined;
    items.push({
      entryId,
      title:
        getOPDSLocalizedText(pub?.metadata?.title) ||
        (typeof acqLink.title === 'string' ? acqLink.title : '') ||
        'Untitled',
      acquisitionHref: acqLink.href,
      coverHref: getOPDSCoverHref(pub),
      metadata: Object.keys(metadata).length ? metadata : undefined,
      mimeType: typeof acqLink.type === 'string' ? acqLink.type : 'application/octet-stream',
      updated,
      baseURL,
    });
  }
  return items;
}

/**
 * Fetch and parse an OPDS feed URL.
 */
const MAX_DISCOVERY_DEPTH = 2;

export function isValidOPDSJsonFeed(value: unknown): value is OPDSFeed {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return [obj['publications'], obj['navigation'], obj['groups'], obj['links']].some(Array.isArray);
}

export async function fetchFeed(
  url: string,
  username: string,
  password: string,
  customHeaders: Record<string, string>,
  catalog: OPDSCatalog,
  visited: Set<string> = new Set(),
  depth = 0,
  signal?: AbortSignal,
): Promise<{ feed: OPDSFeed; baseURL: string } | null> {
  const safeUrl = resolveSafeHttpURL(url, catalog.url);
  if (!safeUrl || visited.has(safeUrl)) return null;
  visited.add(safeUrl);

  const sameOrigin = isSameOriginAsCatalog(safeUrl, catalog.url);
  const reqUsername = sameOrigin ? username : '';
  const reqPassword = sameOrigin ? password : '';
  const reqHeaders = sameOrigin ? customHeaders : {};

  const useProxy = isWebAppPlatform();
  const timeoutController = signal ? null : new AbortController();
  const timeoutId = timeoutController
    ? setTimeout(() => timeoutController.abort(), DEFAULT_FEED_TIMEOUT_MS)
    : undefined;
  const effectiveSignal = signal ?? timeoutController?.signal;

  let res: Response;
  let text: string;
  try {
    res = await fetchWithAuth(
      safeUrl,
      reqUsername,
      reqPassword,
      useProxy,
      effectiveSignal ? { signal: effectiveSignal } : {},
      reqHeaders,
      allowsSelfSignedCertAt(catalog, safeUrl),
    );
    if (!res.ok) {
      console.error(`OPDS sync: failed to fetch ${safeUrl}: ${res.status} ${res.statusText}`);
      return null;
    }
    text = await res.text();
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }

  const baseURL = normalizeResponseBaseURL(res.url, safeUrl, res.headers?.get?.('x-final-url'));

  if (looksLikeXMLContent(text)) {
    const doc = parseOPDSXML(text);
    const localName = doc?.documentElement?.localName;

    if (localName === 'feed') {
      try {
        return { feed: getFeed(doc) as OPDSFeed, baseURL };
      } catch (error) {
        console.error(`OPDS sync: failed to parse XML feed at ${safeUrl}:`, error);
        return null;
      }
    }

    // HTML auto-discovery (bounded to prevent cyclic redirects)
    if (depth < MAX_DISCOVERY_DEPTH) {
      const htmlDoc = new DOMParser().parseFromString(text, 'text/html' as DOMParserSupportedType);
      const link = htmlDoc.head
        ? Array.from(htmlDoc.head.querySelectorAll('link')).find((el) =>
            isOPDSCatalog(el.getAttribute('type') ?? ''),
          )
        : null;
      const href = link?.getAttribute('href');
      if (href) {
        const resolvedURL = resolveSafeHttpURL(href, baseURL);
        if (resolvedURL && !visited.has(resolvedURL)) {
          return fetchFeed(
            resolvedURL,
            username,
            password,
            customHeaders,
            catalog,
            visited,
            depth + 1,
            signal,
          );
        }
      }
    }
  } else {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isValidOPDSJsonFeed(parsed)) {
        return { feed: parsed, baseURL };
      }
    } catch {
      // not valid JSON
    }
  }

  console.error(`OPDS sync: could not parse feed at ${safeUrl}`);
  return null;
}

type LinkLike = Pick<OPDSBaseLink, 'href' | 'rel' | 'title' | 'type'> | OPDSNavigationItem;

const NEWNESS_SKIP_RELS = new Set(['search', 'self', 'start', 'up', 'top', 'next', 'previous']);

function hasRel(item: LinkLike, target: string): boolean {
  return getLinkRels(item.rel).includes(target);
}

function isEligibleNewnessHeuristicCandidate(item: LinkLike): boolean {
  if (item.type !== undefined) {
    if (typeof item.type !== 'string' || !isOPDSCatalog(item.type)) return false;
  }
  const rels = getLinkRels(item.rel);
  if (rels.some((r) => NEWNESS_SKIP_RELS.has(r))) return false;
  return true;
}

/**
 * Find the catalog's "by newest" feed URL — the one that lists publications
 * in reverse-chronological order. For library catalogs auto-download follows
 * only this feed (plus its rel=next pages); we deliberately don't crawl the
 * rest of the navigation tree because subscribing to a whole library catalog
 * is rarely what the user wants.
 *
 * Detection order:
 *  1. Authoritative: any link or navigation entry with
 *     rel="http://opds-spec.org/sort/new" (Calibre / Calibre-Web emit this).
 *  2. Title heuristics: "Newest", "Recently Added", "Latest", "Recent",
 *     "By date", etc. (Standard Ebooks, ManyBooks, custom catalogs.)
 *  3. Href heuristics: ?sort_order=release_date (Project Gutenberg),
 *     /new-releases, /recently-added, ?sort=new, etc.
 *
 * Returns undefined when no candidate matches — the caller then treats the
 * catalog as a directory-style feed and crawls its subsections instead.
 */
export function findNewestFeedURL(feed: OPDSFeed, baseURL: string): string | undefined {
  const candidates: LinkLike[] = [
    ...(Array.isArray(feed.links) ? feed.links : []),
    ...(Array.isArray(feed.navigation) ? feed.navigation : []),
  ];

  // 1. Strong match by rel.
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    if (typeof c.href === 'string' && c.href && hasRel(c, SORT_NEW_REL)) {
      const safe = resolveSafeHttpURL(c.href, baseURL);
      if (safe) return safe;
    }
  }

  // 2. Title keyword.
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    if (
      typeof c.href === 'string' &&
      c.href &&
      typeof c.title === 'string' &&
      c.title &&
      isEligibleNewnessHeuristicCandidate(c) &&
      NEWNESS_TITLE_RE.test(c.title)
    ) {
      const safe = resolveSafeHttpURL(c.href, baseURL);
      if (safe) return safe;
    }
  }

  // 3. Href shape — last resort for catalogs that don't label their links.
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    if (
      typeof c.href === 'string' &&
      c.href &&
      isEligibleNewnessHeuristicCandidate(c) &&
      NEWNESS_HREF_RE.test(c.href)
    ) {
      const safe = resolveSafeHttpURL(c.href, baseURL);
      if (safe) return safe;
    }
  }

  return undefined;
}

export function feedHasContent(feed: OPDSFeed): boolean {
  if (Array.isArray(feed.publications) && feed.publications.length > 0) return true;
  if (
    Array.isArray(feed.groups) &&
    feed.groups.some((g) => Array.isArray(g?.publications) && g.publications.length > 0)
  ) {
    return true;
  }
  return false;
}

// Rels that must not be treated as subdirectories when crawling a
// directory-style catalog: facets and structural links (self/up/start/…)
// would re-list the same feed under another sort order or escape the
// subscribed folder into its parent.
const CRAWL_SKIP_RELS = [REL.FACET, 'self', 'start', 'up', 'top', 'search'];

/**
 * Collect sub-catalog URLs from a feed's navigation entries — the
 * subdirectories of a directory-style catalog (copyparty and other file
 * servers expose folders as rel="subsection" entries). Entries with a
 * non-catalog media type or a facet/structural rel are skipped; a missing
 * type is accepted since many servers omit it on navigation entries.
 */
export function getSubsectionURLs(feed: OPDSFeed, baseURL: string): string[] {
  const urls: string[] = [];
  for (const item of Array.isArray(feed.navigation) ? feed.navigation : []) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.href !== 'string' || !item.href) continue;
    const rels = getLinkRels(item.rel);
    if (rels.some((rel) => CRAWL_SKIP_RELS.includes(rel))) continue;
    if (item.type !== undefined && (typeof item.type !== 'string' || !isOPDSCatalog(item.type)))
      continue;
    const safe = resolveSafeHttpURL(item.href, baseURL);
    if (safe) urls.push(safe);
  }
  return urls;
}

interface CrawlContext {
  catalog: OPDSCatalog;
  knownIds: Set<string>;
  username: string;
  password: string;
  customHeaders: Record<string, string>;
  visited: Set<string>;
  /** Follow subsection navigation entries (directory-style catalogs). */
  crawlNav: boolean;
}

/**
 * Walk feeds breadth-first from an already-fetched start feed, collecting
 * new PendingItems. Every feed's rel=next chain is followed up to
 * MAX_PAGES_PER_FEED pages. When ctx.crawlNav is set, subsection navigation
 * entries are followed too, at most MAX_CRAWL_DEPTH levels below the start
 * feed and MAX_FEEDS_PER_CRAWL fetches in total.
 */
async function crawlFeeds(
  start: { feed: OPDSFeed; baseURL: string },
  ctx: CrawlContext,
): Promise<PendingItem[]> {
  const items: PendingItem[] = [];
  const queue: Array<{ url: string; depth: number; page: number }> = [];

  const processFeed = (feed: OPDSFeed, baseURL: string, depth: number, page: number) => {
    ctx.visited.add(baseURL);
    const newItems = collectNewEntries(feed, ctx.knownIds, baseURL);
    // Mark as known so a book listed by several crawled feeds is only
    // collected once.
    for (const item of newItems) ctx.knownIds.add(item.entryId);
    items.push(...newItems);

    const nextHref = getNextPageUrl(feed);
    if (nextHref && page < MAX_PAGES_PER_FEED) {
      const nextURL = resolveSafeHttpURL(nextHref, baseURL);
      if (nextURL && !ctx.visited.has(nextURL)) {
        ctx.visited.add(nextURL);
        queue.push({ url: nextURL, depth, page: page + 1 });
      }
    }

    if (ctx.crawlNav && depth < MAX_CRAWL_DEPTH) {
      for (const subURL of getSubsectionURLs(feed, baseURL)) {
        if (ctx.visited.has(subURL)) continue;
        ctx.visited.add(subURL);
        queue.push({ url: subURL, depth: depth + 1, page: 1 });
      }
    }
  };

  processFeed(start.feed, start.baseURL, 0, 1);

  let fetches = 1; // the start feed was already fetched by the caller
  while (queue.length > 0 && fetches < MAX_FEEDS_PER_CRAWL) {
    const node = queue.shift()!;
    const next = await fetchFeed(
      node.url,
      ctx.username,
      ctx.password,
      ctx.customHeaders,
      ctx.catalog,
    );
    fetches++;
    if (!next) continue;
    ctx.visited.add(next.baseURL);
    processFeed(next.feed, next.baseURL, node.depth, node.page);
  }
  if (queue.length > 0) {
    console.warn(
      `OPDS sync: catalog "${ctx.catalog.name}" crawl budget exhausted; ${queue.length} sub-feed(s) skipped`,
    );
  }

  return items;
}

/** Throws, or resolves false, when the catalog's root feed can't be read. */
export async function checkCatalogFeed(catalog: OPDSCatalog): Promise<boolean> {
  const customHeaders = normalizeCustomHeaders(catalog.customHeaders);
  const root = await fetchFeed(
    catalog.url,
    catalog.username ?? '',
    catalog.password ?? '',
    customHeaders,
    catalog,
  );
  if (!root) return false;
  // JSON is cast to a feed unchecked, so any JSON page would otherwise pass.
  const { navigation, publications, groups, links } = root.feed;
  return [navigation, publications, groups, links].some(Array.isArray);
}

/**
 * Check a catalog for new items. Pure discovery — no downloads, no state
 * mutations.
 *
 * Library catalogs (those exposing a "by newest" feed, see
 * findNewestFeedURL) are checked through that feed and its rel=next pages
 * only. Catalogs without one are directory-style listings (e.g. copyparty):
 * the subscribed URL itself is the acquisition feed and its subsection
 * navigation entries are subdirectories, which are crawled breadth-first so
 * books in subfolders are downloaded too (#4272).
 */
export async function checkFeedForNewItems(
  catalog: OPDSCatalog,
  state: OPDSSubscriptionState,
): Promise<PendingItem[]> {
  const knownIds = new Set(state.knownEntryIds);
  const customHeaders = normalizeCustomHeaders(catalog.customHeaders);
  const username = catalog.username ?? '';
  const password = catalog.password ?? '';
  const visited = new Set<string>([catalog.url]);

  const root = await fetchFeed(catalog.url, username, password, customHeaders, catalog);
  if (!root) return [];
  visited.add(root.baseURL);

  const ctx: CrawlContext = {
    catalog,
    knownIds,
    username,
    password,
    customHeaders,
    visited,
    crawlNav: false,
  };

  const newestURL = findNewestFeedURL(root.feed, root.baseURL);
  if (newestURL) {
    if (!visited.has(newestURL)) {
      visited.add(newestURL);
      const newest = await fetchFeed(newestURL, username, password, customHeaders, catalog);
      if (newest) {
        visited.add(newest.baseURL);
        if (feedHasContent(newest.feed)) return crawlFeeds(newest, ctx);
      }
    }
    // Broken or empty "by newest" feed: fall back to the root feed's own
    // publications, still without crawling navigation.
    return crawlFeeds(root, ctx);
  }

  if (!feedHasContent(root.feed) && getSubsectionURLs(root.feed, root.baseURL).length === 0) {
    console.warn(
      `OPDS sync: catalog "${catalog.name}" has no publications or subdirectories; skipping`,
    );
    return [];
  }
  return crawlFeeds(root, { ...ctx, crawlNav: true });
}
