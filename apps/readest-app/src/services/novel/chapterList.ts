/**
 * Heuristic chapter-list extraction for web-novel table-of-contents pages.
 *
 * Parses the RAW page HTML with `DOMParser` — a detached document has no
 * browsing context, so nothing executes or loads; we only read strings out of
 * it. (`sanitizeForParsing` is deliberately NOT used here: DOMPurify's
 * defaults strip every `<meta>` tag, and `og:novel:*` metadata is the best
 * title/author signal on most novel sites.) Everything extracted is either
 * XML-escaped by `buildEpub` or run through `sanitizeHtml` before it reaches
 * a rendered page.
 */

import { ConversionError } from '@/services/send/conversion/types';
import { stubTranslation as _ } from '@/utils/misc';
import type { FetchedPage } from './novelImport';

export interface NovelChapterLink {
  title: string;
  url: string;
}

export interface NovelToc {
  title: string;
  author: string;
  coverUrl: string | null;
  chapters: NovelChapterLink[];
  /**
   * Fields that came from a page-level guess (the `<title>` tag, a site-wide
   * `meta[name=author]`) rather than real per-work metadata. A chapter-index
   * page is often just a list of links, so a chapter page may know better.
   */
  weak: { title: boolean; author: boolean };
}

export interface WorkMetadata {
  title: string | null;
  author: string | null;
}

/** Fewer links than this is not a chapter list. */
const MIN_CHAPTER_LINKS = 5;

/**
 * The chosen container must hold at least this fraction of all chapter-like
 * links on the page. "Latest chapters" sidebars (a handful of links) fail the
 * bar; the full list passes; when the full list is split across siblings the
 * common parent wins instead.
 */
const CONTAINER_COVERAGE = 0.8;

const CHAPTER_TEXT_PATTERNS = [
  // Traditional forms too (節, 話, 萬, 兩); some sites number chapters as 页/頁.
  /第\s*[0-9０-９零〇一二三四五六七八九十百千万萬两兩]+\s*[章节節回卷集部篇话話页頁]/,
  /\bchapter\s*[0-9]+/i,
  /\bch\.?\s*[0-9]+\b/i,
  /\bepisode\s*[0-9]+/i,
  /^[0-9]+\s*[、.．:：\-]/,
];

const isChapterText = (text: string): boolean => CHAPTER_TEXT_PATTERNS.some((p) => p.test(text));

/** Collapse digit runs so `/book/1/482.html` and `/book/1/7.html` compare equal. */
const hrefTemplate = (url: URL): string => url.origin + url.pathname.replace(/[0-9]+/g, '#');

interface LinkEntry {
  el: Element;
  text: string;
  url: URL;
  template: string;
}

/**
 * An href that names the page's own host but drops the scheme
 * (`parahumans.wordpress.com/2013/11/19/interlude-end/`) reads as a path
 * relative to the page; the author meant the host, and the site redirects it
 * there, so read it as a link to the host.
 */
const withSchemeRestored = (href: string, pageHost: string): string =>
  pageHost && href.toLowerCase().startsWith(`${pageHost}/`) ? `//${href}` : href;

const hostnameOf = (pageUrl: string): string => {
  try {
    return new URL(pageUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
};

const resolveHref = (href: string, pageUrl: string): URL | null => {
  if (!href || href.startsWith('#')) return null;
  try {
    const url = new URL(withSchemeRestored(href, hostnameOf(pageUrl)), pageUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
};

const collectLinks = (doc: Document, pageUrl: string): LinkEntry[] => {
  const entries: LinkEntry[] = [];
  for (const el of doc.querySelectorAll('a[href]')) {
    const url = resolveHref(el.getAttribute('href') || '', pageUrl);
    if (!url) continue;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    entries.push({ el, text, url, template: hrefTemplate(url) });
  }
  return entries;
};

const majorityTemplate = (
  entries: Pick<LinkEntry, 'template'>[],
): { template: string; count: number } | null => {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.template, (counts.get(entry.template) || 0) + 1);
  }
  let best: { template: string; count: number } | null = null;
  for (const [template, count] of counts) {
    if (!best || count > best.count) best = { template, count };
  }
  return best;
};

/**
 * A blog post's permalink: `/2025/03/14/epilogue-2/` (WordPress) or
 * `/2013/11/slug.html` (Blogger). Serials hosted on a blog give every chapter
 * one, and the slug is free text, so "Epilogue" or "E.1" shares neither a
 * numbered title nor an href template with the chapters around it. The slug
 * needs a non-digit, so a day archive (`/2025/03/14/`) isn't read as a post.
 */
const DATED_PERMALINK = /^\/[0-9]{4}\/[0-9]{2}\/(?:[0-9]{2}\/)?[^/]*[^/0-9][^/]*\/?$/;

/** A query makes it an action on the post (`?share=twitter`), not the post. */
const isDatedPost = (url: URL): boolean => !url.search && DATED_PERMALINK.test(url.pathname);

/**
 * The origin whose dated posts make up the chapter list, or null when the
 * chapters aren't blog posts. Needs `MIN_CHAPTER_LINKS` of them, so one dated
 * link on an ordinary novel site doesn't make every post on it a chapter.
 */
const datedPostOrigin = (chapters: Pick<LinkEntry, 'url'>[]): string | null => {
  const counts = new Map<string, number>();
  for (const { url } of chapters) {
    if (isDatedPost(url)) counts.set(url.origin, (counts.get(url.origin) || 0) + 1);
  }
  let best: string | null = null;
  let bestCount = MIN_CHAPTER_LINKS - 1;
  for (const [origin, count] of counts) {
    if (count > bestCount) {
      best = origin;
      bestCount = count;
    }
  }
  return best;
};

const elementDepth = (el: Element): number => {
  let depth = 0;
  for (let node = el.parentElement; node; node = node.parentElement) depth++;
  return depth;
};

/** How many of the links each element around them holds. */
const countLinks = (entries: LinkEntry[]): Map<Element, number> => {
  const counts = new Map<Element, number>();
  for (const { el } of entries) {
    for (let node = el.parentElement; node; node = node.parentElement) {
      counts.set(node, (counts.get(node) || 0) + 1);
    }
  }
  return counts;
};

/**
 * The deepest element containing at least `CONTAINER_COVERAGE` of the
 * chapter-like links — tight enough to exclude sidebars, wide enough to span
 * a list split across columns.
 */
const findChapterContainer = (
  candidates: LinkEntry[],
  minLinks = MIN_CHAPTER_LINKS,
): Element | null => {
  const counts = countLinks(candidates);
  const threshold = Math.max(minLinks, Math.ceil(CONTAINER_COVERAGE * candidates.length));
  let container: Element | null = null;
  let containerDepth = -1;
  for (const [el, count] of counts) {
    if (count < threshold) continue;
    const depth = elementDepth(el);
    if (depth > containerDepth) {
      container = el;
      containerDepth = depth;
    }
  }
  return container;
};

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** 第一百零一 → 101, 第一萬零二 → 10002. */
const parseChineseNumber = (numeral: string): number => {
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const ch of numeral) {
    if (ch in CN_DIGITS) digit = CN_DIGITS[ch]!;
    else if (ch in CN_UNITS) {
      section += (digit || 1) * CN_UNITS[ch]!;
      digit = 0;
    } else if (ch === '万' || ch === '萬') {
      total += (section + digit) * 10000;
      section = 0;
      digit = 0;
    }
  }
  return total + section + digit;
};

/** Chapter number in the title (the last 第N, arabic or Chinese, so 第一卷
 *  第六章 reads 6), else the last digit run in the URL path — used only to
 *  detect newest-first ordering. `readPath: false` skips the URL fallback. */
const chapterNumber = (entry: LinkEntry, readPath = true): number | null => {
  // Full-width digits (第１２頁) read as ASCII.
  const text = entry.text.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  const numeral = [
    ...text.matchAll(/第\s*([0-9]+|[零〇一二三四五六七八九十百千万萬两兩]+)/g),
  ].pop()?.[1];
  if (numeral) return /^[0-9]/.test(numeral) ? parseInt(numeral, 10) : parseChineseNumber(numeral);
  const numbered =
    text.match(/(?:\bchapter|\bch\.?|\bepisode)\s*([0-9]+)/i) ||
    text.match(/^([0-9]+)\s*[、.．:：\-]/);
  if (numbered?.[1]) return parseInt(numbered[1], 10);
  if (!readPath) return null;
  const pathDigits = entry.url.pathname.match(/([0-9]+)(?=[^0-9]*$)/);
  return pathDigits?.[1] ? parseInt(pathDigits[1], 10) : null;
};

/**
 * Newest-first lists read backwards — reverse when numbers mostly descend.
 * `datedOnly` entries were admitted only as blog posts: the last digit run in
 * their URL is the day or a slug suffix (`/2013/11/19/interlude-end/`), not a
 * chapter number, so they vote only with a number in their title.
 */
const orderChapters = (entries: LinkEntry[], datedOnly: Set<LinkEntry>): LinkEntry[] => {
  let descending = 0;
  let ascending = 0;
  let prev: number | null = null;
  for (const entry of entries) {
    const num = chapterNumber(entry, !datedOnly.has(entry));
    if (num !== null && prev !== null) {
      if (num < prev) descending++;
      else if (num > prev) ascending++;
    }
    if (num !== null) prev = num;
  }
  return descending > ascending ? entries.slice().reverse() : entries;
};

const metaContent = (doc: Document, selectors: string[]): string | null => {
  for (const selector of selectors) {
    const content = doc.querySelector(selector)?.getAttribute('content')?.trim();
    if (content) return content;
  }
  return null;
};

/** "斗破苍穹最新章节_笔趣阁" → "斗破苍穹"; "Title - Read Online" → "Title". */
const cleanTitleTag = (raw: string): string => {
  const first = raw.split(/\s*[|_｜]\s*|\s+[-–—]\s+/)[0]?.trim() || raw.trim();
  return first.replace(/(最新章节列表|最新章节|章节列表|章节目录|全文阅读|无弹窗)+$/, '').trim();
};

/** Meta tags that name the work itself, as opposed to the page or the site. */
const WORK_TITLE_META = [
  'meta[property="og:novel:book_name"]',
  'meta[property="og:title"]',
  'meta[name="twitter:title"]',
];
const WORK_AUTHOR_META = ['meta[property="og:novel:author"]', 'meta[property="books:author"]'];

/** Labels a novel site uses to introduce the writer's name. */
const AUTHOR_LABEL = /(?:作者|著者)\s*[:：]\s*/;
/**
 * Field labels that sit right after the byline on the same line. The flattened
 * text runs them into the name with no separator at all — "作者：五月不行"
 * immediately followed by "日期：2026-08-24" — and no generic rule can tell
 * where such a name ends, so the labels worth cutting at are named here.
 */
const NEXT_FIELD_LABEL = /(?:日期|时间|更新|状态|字数|分类|类别|类型|标签|来源|最新)\s*[:：]/;
/** Trim a byline candidate down to the name. A byline name runs up to the
 *  first separator — whitespace included, since the rest of the line is other
 *  fields, not more name. */
const cleanAuthorName = (raw: string): string => {
  const field = raw.trim().split(/[\s，,。；;、|/]/)[0] ?? '';
  return (field.split(NEXT_FIELD_LABEL)[0] ?? '').slice(0, 32);
};

/**
 * The writer's name from an on-page byline. Walks text nodes instead of
 * matching the flattened `body.textContent`, so the name can be read out of the
 * link that usually wraps it (`作者：<a>NAME</a></span>日期：…`) without the
 * neighbouring field bleeding into it.
 */
const bylineAuthor = (doc: Document): string | null => {
  const body = doc.body;
  if (!body) return null;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent || '';
    const label = text.match(AUTHOR_LABEL);
    if (label?.index === undefined) continue;
    let name = cleanAuthorName(text.slice(label.index + label[0].length));
    if (!name) {
      // The label can end its own node, with the name in a following one, and
      // markup indentation often puts whitespace nodes in between. Only the
      // first non-blank node can be the name: anything past it is the next
      // field, so an empty byline must not reach for the date or a chapter.
      for (let ahead = walker.nextNode(); ahead; ahead = walker.nextNode()) {
        const candidate = (ahead.textContent || '').trim();
        if (!candidate) continue;
        name = cleanAuthorName(candidate);
        break;
      }
    }
    if (name) return name;
  }
  return null;
};

const extractMetadata = (
  doc: Document,
  pageUrl: string,
): { title: string; author: string; coverUrl: string | null; weak: NovelToc['weak'] } => {
  const workTitle = metaContent(doc, WORK_TITLE_META);
  const title =
    workTitle ||
    cleanTitleTag(doc.querySelector('title')?.textContent || '') ||
    new URL(pageUrl).hostname;

  // `meta[name=author]` is routinely set site-wide (to the operator, not the
  // writer), so it counts as a guess rather than work metadata.
  const workAuthor = metaContent(doc, WORK_AUTHOR_META);
  const author = workAuthor || metaContent(doc, ['meta[name="author"]']) || bylineAuthor(doc) || '';

  const rawCover = metaContent(doc, ['meta[property="og:image"]']);
  let coverUrl: string | null = null;
  if (rawCover) {
    try {
      const resolved = new URL(rawCover, pageUrl);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        coverUrl = resolved.href;
      }
    } catch {
      /* unparseable cover URL — cover is optional */
    }
  }
  return { title, author, coverUrl, weak: { title: !workTitle, author: !workAuthor } };
};

/** Headings a chapter page uses for the work title and the writer's byline. */
const WORK_TITLE_HEADINGS = ['h1[class*="title"]', 'h2[class*="title"]'];
const WORK_AUTHOR_HEADINGS = [
  '[class*="byline"]',
  '[rel="author"]',
  // An "author's note" box is a message from the writer, not their name.
  '[class*="author"]:not([class*="author-note"])',
];

const headingText = (doc: Document, selectors: string[]): string | null => {
  for (const selector of selectors) {
    const text = doc.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
    // A heading naming the chapter ("Chapter 7") describes this page, not the
    // work — the same test that recognizes chapter links recognizes it here.
    if (text && !isChapterText(text)) return text;
  }
  return null;
};

/**
 * Work title and author as advertised by a single chapter page. Chapter pages
 * usually carry the real per-work metadata even when the chapter-index page is
 * nothing but a list of links, so this backfills what the index couldn't say.
 * Returns `null` per field when the page offers no better answer than the
 * index already had — notably the site-wide `meta[name=author]`, which is
 * deliberately not consulted here.
 */
export function parseWorkMetadata(html: string, _pageUrl?: string): WorkMetadata {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const titleTag = cleanTitleTag(doc.querySelector('title')?.textContent || '');
  return {
    title:
      metaContent(doc, WORK_TITLE_META) ||
      headingText(doc, WORK_TITLE_HEADINGS) ||
      (titleTag && !isChapterText(titleTag) ? titleTag : null) ||
      null,
    author:
      metaContent(doc, WORK_AUTHOR_META) ||
      headingText(doc, WORK_AUTHOR_HEADINGS)?.replace(/^by\s+/i, '') ||
      null,
  };
}

/**
 * Parse a web-novel TOC page into title/author/cover metadata plus an ordered
 * chapter list. Returns `null` when the page doesn't look like a chapter list
 * (fewer than `MIN_CHAPTER_LINKS` chapter-like links).
 */
export function parseChapterList(html: string, pageUrl: string): NovelToc | null {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const links = collectLinks(doc, pageUrl);

  // Chapter-like links: recognizable chapter titles, or — when titles carry
  // no numbers ("Prologue", "The End") — the page's dominant href template.
  let candidates = links.filter((entry) => isChapterText(entry.text));
  if (candidates.length < MIN_CHAPTER_LINKS) {
    const majority = majorityTemplate(links);
    if (!majority || majority.count < MIN_CHAPTER_LINKS) return null;
    candidates = links.filter((entry) => entry.template === majority.template);
  }

  const container = findChapterContainer(candidates);
  if (!container) return null;

  // Keep the container's chapter-like links in document order; also admit
  // same-template links whose titles didn't match (a "Prologue" row inside a
  // numbered list), and, when the chapters are posts on a blog, the other
  // posts the list links to (an "Epilogue" whose slug matches no template).
  // Dedup by URL — many lists repeat entries.
  const candidateSet = new Set(candidates);
  const template = majorityTemplate(candidates)?.template;
  const blogOrigin = datedPostOrigin(candidates.filter((entry) => container.contains(entry.el)));
  const seen = new Set<string>();
  const contained: LinkEntry[] = [];
  const datedOnly = new Set<LinkEntry>();
  for (const entry of links) {
    if (!container.contains(entry.el)) continue;
    const matched = candidateSet.has(entry) || entry.template === template;
    const blogPost = entry.url.origin === blogOrigin && isDatedPost(entry.url);
    if (!matched && !blogPost) continue;
    if (seen.has(entry.url.href)) continue;
    seen.add(entry.url.href);
    contained.push(entry);
    if (!matched) datedOnly.add(entry);
  }
  if (contained.length < MIN_CHAPTER_LINKS) return null;

  const ordered = orderChapters(contained, datedOnly);
  return {
    ...extractMetadata(doc, pageUrl),
    chapters: ordered.map((entry) => ({ title: entry.text, url: entry.url.href })),
  };
}

const PAGE_PARAM =
  /^(?:p|pg|paged?|page[-_]?(?:no|num|index)|(?:chapters?|list|toc)[-_]?page|offset|start)$/i;
/** What a page's path adds to the list's: `/2`, `/page/2`, `/index_2`, or `_2` after an id. */
const PAGE_PATH = /^(?:_|\/(?:(?:page|index|list|p)[-_/]?)?)([0-9]+)$/i;

/** Without the trailing slash, `index.html` or extension. */
const trimmedPath = (url: URL): string =>
  url.pathname.replace(/\/(?:index\.[a-z]+)?$|\.[a-z]+$/i, '');

const queryWithoutPage = (url: URL): string =>
  [...url.searchParams]
    .filter(([name]) => !PAGE_PARAM.test(name))
    .map((param) => param.join('='))
    .sort()
    .join('&');

/**
 * The path of the chapter list, whichever of its pages `list` is. A bare number
 * is only read as a page when it is a 1 after an id: `/novel/7` is a novel, not
 * page 7.
 */
const listPath = (list: URL): string =>
  trimmedPath(list)
    .replace(/\/(?:page[-_/]?|index[-_])[0-9]+$/i, '')
    .replace(/([0-9])[_/]1$/, '$1');

/**
 * Which page of the chapter list at `list` this address is: 0 for the bare
 * list, null for anything else. Only the address is trusted. The words on a
 * link ("Next", "2") can lead to the next chapter or to another novel.
 */
const listPageNumber = (url: URL, list: URL): number | null => {
  if (url.host !== list.host || queryWithoutPage(url) !== queryWithoutPage(list)) return null;
  const stem = listPath(list);
  const path = trimmedPath(url);
  if (!path.startsWith(stem)) return null;
  const added = path.slice(stem.length);
  const param = [...url.searchParams].find(([name]) => PAGE_PARAM.test(name));
  if (!added && !param) return 0;
  // At the root of a site, `/2` and `?p=2` are as likely a novel or a post.
  if (!stem && !/page|index/i.test(added || param![0])) return null;
  // `/12_2/` is page 2 of `/12/`, but `/lantern_2` may be a sequel.
  if (added.startsWith('_') && !/[0-9]$/.test(stem)) return null;
  const number = added ? PAGE_PATH.exec(added)?.[1] : /^[0-9]+$/.exec(param![1])?.[0];
  return number ? parseInt(number, 10) : null;
};

/** An address with its numbers left out, the query's too. */
const shapeOf = (url: URL): string => url.href.replace(/[0-9]+/g, '#');

/** Where a link sits in its page, as the index of each ancestor among its siblings. */
const placeOf = (el: Element): string => {
  const path: number[] = [];
  for (let node = el; node.parentElement; node = node.parentElement) {
    path.push(Array.prototype.indexOf.call(node.parentElement.children, node));
  }
  return path.join('/');
};

interface PageLink {
  entry: LinkEntry;
  place: string;
}

/**
 * The chapters of the whole list when it is split over pages (#10076), given
 * those `parseChapterList` found on the `first` one. Reads the further pages
 * one after another, until there are none or `limit` chapters are known, and
 * throws when one can't be read: the list would be short without a word.
 */
export async function followListPages(
  chapters: NovelChapterLink[],
  first: FetchedPage,
  readPage: (url: string) => Promise<FetchedPage>,
  limit: number,
  translate: (key: string, options?: Record<string, number | string>) => string,
): Promise<NovelChapterLink[]> {
  const list = new URL(first.finalUrl);
  const urls = chapters.map(({ url }) => new URL(url));
  const template = majorityTemplate(urls.map((url) => ({ template: hrefTemplate(url) })))?.template;
  const blogOrigin = datedPostOrigin(urls.map((url) => ({ url })));

  // Chapters can be numbered like pages (`/novel/lantern/2`, `?id=7&p=2`).
  const shape = majorityTemplate(urls.map((url) => ({ template: shapeOf(url) })))?.template;
  const pageNumber = (url: URL): number | null =>
    shapeOf(url) === shape ? null : listPageNumber(url, list);

  // Most sites keep a novel's chapters in a folder of its name or id
  // (`/novel/lantern/`), others those of all novels in one (`/chapter/`).
  const novel = listPath(list)
    .split('/')
    .filter((part) => !/^(?:chapters?|toc|list|index)$/i.test(part))
    .pop();
  const inNovel = (url: URL): boolean =>
    !!novel && trimmedPath(url).split('/').slice(0, -1).includes(novel);
  const named = urls.filter(inNovel).length * 2 > urls.length;
  // Beside the novel's folder are those of other novels (`/novel/harbor/`).
  const novels = urls.find(inNovel)?.pathname.split(`/${novel}/`)[0];
  const inOther = (url: URL): boolean => !inNovel(url) && url.pathname.startsWith(`${novels}/`);
  const ownLinks = (page: PageLink[]): PageLink[] =>
    named ? page.filter(({ entry }) => inNovel(entry.url)) : page;

  const read = ({ html, finalUrl }: FetchedPage, number: number) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    let next: { url: string; number: number } | null = null;
    for (const el of doc.querySelectorAll('a[href], link[rel~="next"][href], option[value]')) {
      const href = el.getAttribute(el.hasAttribute('href') ? 'href' : 'value') || '';
      // A menu's value is often a bare number that only its script understands.
      const url =
        /[/?]/.test(href) || el.localName !== 'option' ? resolveHref(href, finalUrl) : null;
      const linked = url && pageNumber(url);
      if (!url || !linked || linked <= number || (next && linked >= next.number)) continue;
      next = { url: url.href, number: linked };
    }
    const links = collectLinks(doc, finalUrl)
      .filter(
        ({ text, url, template: own }) =>
          pageNumber(url) === null &&
          (isChapterText(text) ||
            own === template ||
            (url.origin === blogOrigin && isDatedPost(url))),
      )
      .map((entry) => ({ entry, place: `${placeOf(entry.el)} ${entry.url}` }));
    return { next, links };
  };

  const start = listPageNumber(list, list) ?? 0;
  let { next, links } = read(first, start);
  if (!next) return chapters;

  const pages = [links];
  const places = new Map(links.map(({ place }) => [place, 1]));
  const found = new Set(ownLinks(links).map(({ entry }) => entry.url.href));
  while (next && found.size < limit) {
    const { url, number }: { url: string; number: number } = next;
    ({ next, links } = read(await readPage(url), number));
    const shown = new Set(links.map(({ place }) => place));
    const repeated = pages.some((page) => {
      const own = ownLinks(page);
      return own.filter(({ place }) => !shown.has(place)).length * 10 < own.length;
    });
    // The first page again: it has a second address, or the pages are those
    // of its comments.
    if (repeated && pages.length === 1) {
      if (number > 1) break;
      continue;
    }
    const before = new Set(pages[pages.length - 1]!.map(({ place }) => place));
    if (repeated || ownLinks(links).every(({ place }) => before.has(place))) {
      throw new ConversionError(
        translate(_('Could not read page {{page}} of the chapter list. Try again in a moment.'), {
          // Opened at page 3, the next one is page 4. An offset isn't a page.
          page: start && number === start + pages.length ? number : pages.length + 1,
        }),
        'parse_failed',
      );
    }
    pages.push(links);
    for (const place of shown) places.set(place, (places.get(place) || 0) + 1);
    for (const { entry } of ownLinks(links)) found.add(entry.url.href);
  }
  if (pages.length === 1) return chapters;

  const times = new Map<string, number>();
  for (const { entry } of pages.flat()) {
    times.set(entry.url.href, (times.get(entry.url.href) || 0) + 1);
  }
  const isMoving = ({ place }: PageLink): boolean => places.get(place) === 1;
  const listLinks = (page: PageLink[]): PageLink[] => {
    if (!named) {
      const moving = page.filter(isMoving).map(({ entry }) => entry);
      const container = findChapterContainer(moving, 1);
      return page.filter(({ entry }) => container?.contains(entry.el));
    }
    // A chapter's only link is in the list. "Start reading" and the latest
    // chapters are second links to chapters of the list. A link beside two of
    // the only ones is in the list too, unless it is another novel's.
    const only = ownLinks(page).filter(({ entry }) => times.get(entry.url.href) === 1);
    const counts = countLinks(only.map(({ entry }) => entry));
    const groupOf = ({ entry }: PageLink): Element | null => {
      let node = entry.el.parentElement;
      while (node && (counts.get(node) || 0) < 2) node = node.parentElement;
      return node;
    };
    const groups = only.map(groupOf);
    const lists = new Set(groups.filter((group, i) => groups.indexOf(group) !== i));
    return page.filter(
      (link) => only.includes(link) || (lists.has(groupOf(link)) && !inOther(link.entry.url)),
    );
  };

  // Each chapter counts once, at the last of these: a link beside the list
  // unless every page has it in that place, the first link of a chapter pinned
  // in the list, and its other links there.
  const inList = pages.flatMap(listLinks);
  const beside = named ? pages.flatMap(ownLinks) : [];
  const chosen = new Map(
    [
      ...beside.filter(({ place }) => places.get(place)! < pages.length),
      ...beside.filter(isMoving),
      // With pages left unread (`next`), these can be the latest chapters.
      ...inList.filter((link) => !isMoving(link) && (named || !next)).reverse(),
      ...inList.filter(isMoving),
    ].map((link) => [link.entry.url.href, link]),
  );
  const entries = pages
    .flat()
    .filter((link) => chosen.get(link.entry.url.href) === link)
    .map(({ entry }) => entry);
  const datedOnly = new Set(
    entries.filter((entry) => !isChapterText(entry.text) && entry.template !== template),
  );
  return orderChapters(entries, datedOnly).map(({ text, url }) => ({ title: text, url: url.href }));
}
