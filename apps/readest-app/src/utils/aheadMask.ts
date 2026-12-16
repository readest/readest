const SVG_NS = 'http://www.w3.org/2000/svg';
export const AHEAD_MASK_KEY = 'ahead-mask';
const MEDIA_SEL = 'img, svg, canvas, video, math';
const LEAF_SEL = 'path, rect, circle, ellipse, line, polyline, polygon, use, image, mspace';
const RUBY_SKIP_SEL = 'rt, rp, rtc';
const RUBY_INERT_SEL = `rt, rtc, [cfi-inert], ${MEDIA_SEL}`;
const NON_TEXT_SEL = `${MEDIA_SEL}, iframe, object, embed, hr, input, textarea, select, button`;
const SPLIT_SKIP_SEL = 'rt, rp, rtc, video, canvas, [cfi-inert]';
const NON_OPAQUE_RE =
  /^(?:transparent|none|initial|inherit|unset|revert|currentcolor)$|\b(?:var|env|calc|color-mix|light-dark)\(/i;

export type AheadMaskPageBounds = { left: number; top: number; right: number; bottom: number };
export type AheadMaskRect = AheadMaskPageBounds & {
  width: number;
  height: number;
  page?: AheadMaskPageBounds | null;
};
export type AheadMaskDrawOptions = {
  color?: string;
  opacity?: number;
  extraRects?: AheadMaskRect[];
  getExtraRects?: () => AheadMaskRect[];
  skipRangeRects?: boolean;
};
export type AheadMaskOverlayer = {
  add: (k: string, r: Range, d: typeof drawAheadMask, o?: AheadMaskDrawOptions) => void;
  remove: (k: string) => void;
};
export type AheadMaskView = {
  renderer: { getContents: () => { doc?: Document; index?: number; overlayer?: unknown }[] };
};
export type ApplyAheadMaskOptions = {
  visibleRange?: Range | null;
  unstyledPdf?: boolean;
  invertedPdf?: boolean;
  overlayDarkPdf?: boolean;
  key?: string;
};
export const drawAheadMask = (
  rects: AheadMaskRect[],
  opts: AheadMaskDrawOptions = {},
): SVGElement => {
  const { color = '#ffffff', opacity = 1, extraRects, getExtraRects, skipRangeRects } = opts;
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('fill', color);
  g.setAttribute('fill-opacity', String(opacity));
  g.style.pointerEvents = 'none';
  const extra = getExtraRects ? getExtraRects() : extraRects;
  const all = skipRangeRects ? (extra ?? []) : extra?.length ? [...rects, ...extra] : rects;
  for (const r of all) {
    const p = r.page;
    const x = p ? Math.max(r.left, p.left) : r.left;
    const y = p ? Math.max(r.top, p.top) : r.top;
    const w = (p ? Math.min(r.right, p.right) : r.right) - x;
    const h = (p ? Math.min(r.bottom, p.bottom) : r.bottom) - y;
    if (w <= 0 || h <= 0) continue;
    const el = document.createElementNS(SVG_NS, 'rect');
    el.setAttribute('x', `${x}`);
    el.setAttribute('y', `${y}`);
    el.setAttribute('width', `${w}`);
    el.setAttribute('height', `${h}`);
    g.append(el);
  }
  // Prevent foliate Overlayer from hit-testing the ahead mask as an annotation.
  rects.length = 0;
  return g;
};
const isOpaqueColor = (color: string | null | undefined): boolean => {
  const c = color?.trim().toLowerCase();
  if (!c || NON_OPAQUE_RE.test(c)) return false;
  if (c.startsWith('#')) return /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{3}f|[0-9a-f]{6}ff)$/.test(c);
  const a = c.includes('/')
    ? c.slice(c.lastIndexOf('/') + 1, -1).trim()
    : c.match(/^(?:rgba?|hsla?)\((?:[^,]+,){3}([^)]+)\)$/)?.[1]?.trim();
  if (a === undefined) return true;
  const n = Number(a.replace('%', ''));
  return Number.isFinite(n) && (a.endsWith('%') ? n / 100 : n) >= 1;
};
const blendWhiteOverlay = (color: string): string => {
  const c = color.trim();
  const h = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  const m = h
    ? [0, 1, 2].map((i) =>
        Number.parseInt(h.length === 3 ? h[i]! + h[i]! : h.slice(i * 2, i * 2 + 2), 16),
      )
    : c
        .match(/^rgba?\(([^)]+)\)$/i)?.[1]
        ?.split('/')[0]
        ?.trim()
        .split(/[\s,]+/)
        .slice(0, 3)
        .map((t) =>
          Math.max(
            0,
            Math.min(255, Math.round(Number(t.replace('%', '')) * (t.endsWith('%') ? 2.55 : 1))),
          ),
        );
  if (!m || m.length < 3 || m.some(Number.isNaN)) return color;
  const hx = (v: number) => (v <= 127 ? Math.min(255, v * 2) : 255).toString(16).padStart(2, '0');
  return `#${m.map(hx).join('')}`;
};
const readDocBg = (doc?: Document | null, fallbackBg?: string): string => {
  const view = doc?.defaultView;
  if (doc && view) {
    try {
      for (const el of [doc.body, doc.documentElement]) {
        const bg = el ? view.getComputedStyle(el).backgroundColor : '';
        if (isOpaqueColor(bg)) return bg;
      }
      const cssVar = view
        .getComputedStyle(doc.documentElement)
        .getPropertyValue('--theme-bg-color');
      if (isOpaqueColor(cssVar)) return cssVar.trim();
    } catch {}
  }
  return fallbackBg && isOpaqueColor(fallbackBg) ? fallbackBg : '#ffffff';
};
export const resolvePageMaskColor = (
  doc?: Document | null,
  fallbackBg?: string,
  unstyledPdf?: boolean,
  invertedPdf?: boolean,
  overlayDarkPdf?: boolean,
): string => {
  const isPdf =
    (unstyledPdf || invertedPdf || overlayDarkPdf) &&
    Boolean(doc?.querySelector?.('.textLayer[data-main-rotation]'));
  if (!isPdf) return readDocBg(doc, fallbackBg);
  if (unstyledPdf) return '#ffffff';
  return invertedPdf ? '#000000' : blendWhiteOverlay(readDocBg(doc, fallbackBg));
};
const hasMaskableContent = (range: Range): boolean => {
  if (range.collapsed) return false;
  if (range.toString().length > 0) return true;
  try {
    return range.cloneContents().querySelector(NON_TEXT_SEL) !== null;
  } catch {
    return false;
  }
};
export const buildAheadRange = (
  doc: Document,
  activeRange: Range,
  visibleRange?: Range | null,
): Range | null => {
  const root = doc.body ?? doc.documentElement;
  if (!root?.contains(activeRange.endContainer)) return null;
  try {
    const ahead = doc.createRange();
    ahead.setStart(activeRange.endContainer, activeRange.endOffset);
    if (visibleRange && root.contains(visibleRange.endContainer)) {
      if (ahead.compareBoundaryPoints(Range.START_TO_END, visibleRange) <= 0) return null;
      ahead.setEnd(visibleRange.endContainer, visibleRange.endOffset);
    } else {
      ahead.setEnd(root, root.childNodes.length);
    }
    return hasMaskableContent(ahead) ? ahead : null;
  } catch {
    return null;
  }
};
const toEl = (node: Node | null): Element | null =>
  !node ? null : node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;

const getWebKitZoom = (doc: Document): number => {
  if (typeof navigator === 'undefined') return 1;
  if (!/^((?!chrome|android).)*AppleWebKit/i.test(navigator.userAgent)) return 1;
  try {
    const z = Number.parseFloat(doc.defaultView?.getComputedStyle(doc.body).zoom ?? '1');
    return Number.isFinite(z) && z > 0 ? z : 1;
  } catch {
    return 1;
  }
};
const pushRects = (
  out: AheadMaskRect[],
  raw: Iterable<DOMRect>,
  root: DOMRect | null,
  zoom: number,
) => {
  const hasRoot = !!root && root.width > 0 && root.height > 0;
  for (const r of raw) {
    if (r.width <= 0 || r.height <= 0) continue;
    const left = r.left * zoom;
    const top = r.top * zoom;
    const right = r.right * zoom;
    const bottom = r.bottom * zoom;
    let page: AheadMaskPageBounds | null = null;
    if (hasRoot && root) {
      const pl = root.left + Math.floor(((left + right) / 2 - root.left) / root.width) * root.width;
      const pt = root.top + Math.floor(((top + bottom) / 2 - root.top) / root.height) * root.height;
      page = { left: pl, top: pt, right: pl + root.width, bottom: pt + root.height };
    }
    out.push({ left, top, right, bottom, width: r.width * zoom, height: r.height * zoom, page });
  }
};

// Mirror foliate Overlayer's splittable walk so inert/media-only ranges skip raw range rects.
const hasOverlayerSplitContent = (doc: Document, range: Range): boolean => {
  const root = toEl(range.commonAncestorContainer) ?? doc.body ?? doc.documentElement;
  if (!root || root.closest(SPLIT_SKIP_SEL)) return false;
  for (const el of root.querySelectorAll('img, svg, iframe')) {
    if (
      !el.closest(SPLIT_SKIP_SEL) &&
      range.intersectsNode(el) &&
      !(range.endContainer === el && range.endOffset === 0)
    )
      return true;
  }
  const w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let t: Text | null;
  while ((t = w.nextNode() as Text | null)) {
    if (!range.intersectsNode(t) || t.parentElement?.closest(SPLIT_SKIP_SEL)) continue;
    const s = t === range.startContainer ? range.startOffset : 0;
    const e = t === range.endContainer ? range.endOffset : t.data.length;
    if (t.data.slice(s, e).trim()) return true;
  }
  return false;
};
const hasUnreadBase = (doc: Document, box: Element, active: Range, beforeEl?: Element): boolean => {
  const w = doc.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let n: Text | null;
  while ((n = w.nextNode() as Text | null)) {
    const unread = n === active.endContainer ? n.data.slice(active.endOffset) : n.data;
    if (!unread.trim() || n.parentElement?.closest(RUBY_SKIP_SEL)) continue;
    if (active.comparePoint(n, n.data.length) <= 0) continue;
    if (!beforeEl || n.compareDocumentPosition(beforeEl) & Node.DOCUMENT_POSITION_FOLLOWING)
      return true;
  }
  return false;
};
const isActiveRuby = (doc: Document, el: Element, active: Range): boolean => {
  const ruby = el.closest('ruby');
  if (!ruby?.contains(active.endContainer) || !el.closest('rt, rtc')) return false;
  const rbs = Array.from(ruby.querySelectorAll('rb')).filter((rb) => rb.closest('ruby') === ruby);
  const rtc = el.closest('rtc');
  const rts = Array.from((rtc ?? ruby).querySelectorAll('rt')).filter((rt) =>
    rtc ? rt.closest('rtc') === rtc : rt.closest('ruby, rtc') === ruby,
  );
  const idx =
    rbs.length > 0 && rbs.length === rts.length ? rts.indexOf(el.closest('rt') as HTMLElement) : -1;
  return idx !== -1
    ? !hasUnreadBase(doc, rbs[idx]!, active)
    : !hasUnreadBase(doc, ruby, active, el);
};
export const collectRubyAnnotationRects = (
  doc: Document,
  aheadRange: Range,
  activeRange?: Range | null,
): AheadMaskRect[] => {
  try {
    if (!doc.querySelector(RUBY_INERT_SEL)) return [];
    const anc = toEl(aheadRange.commonAncestorContainer);
    const hasRuby = Boolean(activeRange && toEl(activeRange.endContainer)?.closest?.('ruby'));
    const active = (el: Element) =>
      Boolean(hasRuby && activeRange && isActiveRuby(doc, el, activeRange));
    const direct = anc?.closest?.(RUBY_INERT_SEL) ?? null;
    const matched: Element[] = [];
    if (direct) {
      if (!active(direct)) matched.push(direct);
    } else {
      const root = anc ?? doc.body ?? doc.documentElement;
      if (!root) return [];
      for (const el of root.querySelectorAll(RUBY_INERT_SEL)) {
        if (aheadRange.comparePoint(el, 0) > 0 || !aheadRange.intersectsNode(el)) continue;
        if (el.tagName.toLowerCase() === 'rtc' && el.querySelector('rt')) continue;
        if (active(el) || matched[matched.length - 1]?.contains(el)) continue;
        matched.push(el);
      }
    }
    const out: AheadMaskRect[] = [];
    const rootRect = doc.documentElement?.getBoundingClientRect?.() ?? null;
    const zoom = getWebKitZoom(doc);
    for (const el of matched) {
      if (aheadRange.endContainer === el && aheadRange.endOffset === 0) continue;
      const tag = el.tagName.toLowerCase();
      if (!el.childNodes.length || tag === 'video' || (tag === 'math' && !el.textContent?.trim())) {
        pushRects(out, el.getClientRects(), rootRect, zoom);
        continue;
      }
      const sub = doc.createRange();
      sub.selectNodeContents(el);
      const cutS = aheadRange.compareBoundaryPoints(Range.START_TO_START, sub) > 0;
      const cutE = aheadRange.compareBoundaryPoints(Range.END_TO_END, sub) < 0;
      if (cutS) sub.setStart(aheadRange.startContainer, aheadRange.startOffset);
      if (cutE) sub.setEnd(aheadRange.endContainer, aheadRange.endOffset);
      if (sub.collapsed) continue;
      if (el.matches?.(MEDIA_SEL) && !cutS && !cutE) {
        pushRects(out, el.getClientRects(), rootRect, zoom);
      } else {
        pushRects(out, sub.getClientRects(), rootRect, zoom);
        if (tag === 'svg' || tag === 'math') {
          for (const leaf of el.querySelectorAll(LEAF_SEL)) {
            if (sub.intersectsNode(leaf) && !(sub.endContainer === leaf && sub.endOffset === 0))
              pushRects(out, leaf.getClientRects(), rootRect, zoom);
          }
        }
      }
    }
    return out;
  } catch {
    return [];
  }
};
const fullMaskCache = new WeakMap<AheadMaskOverlayer, Map<string, string>>();
const clearFullMask = (ol: AheadMaskOverlayer, key: string) => {
  fullMaskCache.get(ol)?.delete(key);
  ol.remove(key);
};
const applyMask = (
  ol: AheadMaskOverlayer,
  doc: Document,
  range: Range,
  color: string,
  key: string,
  activeRange?: Range | null,
): boolean => {
  const skipRangeRects = !hasOverlayerSplitContent(doc, range);
  let cached = skipRangeRects ? collectRubyAnnotationRects(doc, range, activeRange) : null;
  if (skipRangeRects && !cached!.length) {
    ol.remove(key);
    return false;
  }
  const getExtraRects = () => {
    const next = cached;
    cached = null;
    return next ?? collectRubyAnnotationRects(doc, range, activeRange);
  };
  ol.add(key, range, drawAheadMask, { color, opacity: 1, getExtraRects, skipRangeRects });
  return true;
};
const maskFullDoc = (doc: Document, ol: AheadMaskOverlayer, color: string, key: string) => {
  const root = doc.body ?? doc.documentElement;
  if (!root?.childNodes.length) return clearFullMask(ol, key);
  const cache = fullMaskCache.get(ol);
  if (cache?.get(key) === color) return;
  try {
    const full = doc.createRange();
    full.selectNodeContents(root);
    if (!hasMaskableContent(full) || !applyMask(ol, doc, full, color, key))
      return void cache?.delete(key);
    if (cache) cache.set(key, color);
    else fullMaskCache.set(ol, new Map([[key, color]]));
  } catch {
    clearFullMask(ol, key);
  }
};
export const applyAheadMask = (
  view: AheadMaskView,
  activeRange: Range,
  activeSectionIndex: number,
  fallbackBg?: string,
  opts: ApplyAheadMaskOptions = {},
): void => {
  const { visibleRange, unstyledPdf, invertedPdf, overlayDarkPdf, key = AHEAD_MASK_KEY } = opts;
  const activeDoc = activeRange.endContainer.ownerDocument;
  const activeFrame = activeDoc?.defaultView?.frameElement ?? null;
  let seenActiveDoc = false;
  for (const { doc, index, overlayer } of view.renderer.getContents()) {
    if (!doc || !overlayer) continue;
    const ol = overlayer as AheadMaskOverlayer;
    const color = resolvePageMaskColor(doc, fallbackBg, unstyledPdf, invertedPdf, overlayDarkPdf);
    if (doc === activeDoc) {
      seenActiveDoc = true;
      fullMaskCache.get(ol)?.delete(key);
      const ahead = buildAheadRange(doc, activeRange, visibleRange);
      if (!ahead) ol.remove(key);
      else applyMask(ol, doc, ahead, color, key, activeRange);
    } else if (typeof index === 'number' && index > activeSectionIndex) {
      maskFullDoc(doc, ol, color, key);
    } else if (index === activeSectionIndex) {
      const f = doc.defaultView?.frameElement ?? null;
      const pos = activeFrame && f ? activeFrame.compareDocumentPosition(f) : 1;
      const isAhead = pos & 1 ? seenActiveDoc : Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING);
      if (isAhead) maskFullDoc(doc, ol, color, key);
      else clearFullMask(ol, key);
    } else {
      clearFullMask(ol, key);
    }
  }
};
export const clearAheadMask = (view: AheadMaskView, key = AHEAD_MASK_KEY): void => {
  for (const { overlayer } of view.renderer.getContents()) {
    if (overlayer) clearFullMask(overlayer as AheadMaskOverlayer, key);
  }
};
