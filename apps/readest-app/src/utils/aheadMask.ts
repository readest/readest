export const AHEAD_MASK_KEY = 'ahead-mask';

export interface AheadMaskPageBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface AheadMaskRect extends AheadMaskPageBounds {
  width: number;
  height: number;
  page?: AheadMaskPageBounds | null;
}
export interface AheadMaskDrawOptions {
  color?: string;
  opacity?: number;
  extraRects?: AheadMaskRect[];
  getExtraRects?: () => AheadMaskRect[];
  skipRangeRects?: boolean;
}
export interface AheadMaskOverlayer {
  add: (
    key: string,
    range: Range,
    draw: (rects: AheadMaskRect[], options?: AheadMaskDrawOptions) => SVGElement,
    options?: AheadMaskDrawOptions,
  ) => void;
  remove: (key: string) => void;
}
export interface AheadMaskContent {
  doc?: Document;
  index?: number;
  overlayer?: unknown;
}
export interface AheadMaskView {
  renderer: { getContents: () => AheadMaskContent[] };
}
export interface ApplyAheadMaskOptions {
  visibleRange?: Range | null;
  unstyledPdf?: boolean;
  invertedPdf?: boolean;
  overlayDarkPdf?: boolean;
  key?: string;
}

type Rgb = [number, number, number];
const SVG_NS = 'http://www.w3.org/2000/svg';
const RUBY_SKIP_SEL = 'rt, rtc, rp, [cfi-inert]';
const RUBY_INERT_SEL = 'rt, rtc, canvas, video, math:empty, [cfi-inert]';
const MEDIA_SEL = 'img, svg, canvas, video, math';
const SVG_LEAF_SEL = 'path, rect, circle, ellipse, line, polyline, polygon, use, image, mspace';
const NON_TEXT_SEL = `${MEDIA_SEL}, rt, rtc, ${SVG_LEAF_SEL}, [cfi-inert]`;
const GRAPHIC_LEAF_SEL = `${MEDIA_SEL}, source, track, ${SVG_LEAF_SEL}`;
const NON_OPAQUE_RE =
  /^(?:transparent|none|initial|inherit|unset|revert|revert-layer|currentcolor)$|var\(|^(?:color-mix|light-dark)\(|\bfrom\b|\b(?:calc|min|max|clamp|abs|sign|round|mod|rem|sin|cos|tan|asin|acos|atan|atan2|pow|sqrt|hypot|log|exp|env)\(/;
const RGB_RE =
  /^rgba?\(\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)%?)\s*[,\s]\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)%?)\s*[,\s]\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)%?)/;

export const drawAheadMask = (
  rects: AheadMaskRect[],
  opts: AheadMaskDrawOptions = {},
): SVGElement => {
  const { color = '#ffffff', opacity = 1, extraRects = [], getExtraRects } = opts;
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('fill', color);
  g.style.opacity = String(opacity);
  const extra = getExtraRects?.() ?? extraRects;
  const all = opts.skipRangeRects ? extra : extra.length > 0 ? [...rects, ...extra] : rects;
  for (const r of all) {
    const p = r.page;
    const x = p ? Math.max(r.left, p.left) : r.left;
    const y = p ? Math.max(r.top, p.top) : r.top;
    const w = (p ? Math.min(r.left + r.width, p.right) : r.left + r.width) - x;
    const h = (p ? Math.min(r.top + r.height, p.bottom) : r.top + r.height) - y;
    if (!(w > 0 && h > 0)) continue;
    const el = document.createElementNS(SVG_NS, 'rect');
    el.setAttribute('x', String(x));
    el.setAttribute('y', String(y));
    el.setAttribute('width', String(w));
    el.setAttribute('height', String(h));
    g.append(el);
  }
  // Clear Overlayer hit-test rects and disable pointer events so the mask never intercepts clicks.
  g.style.pointerEvents = 'none';
  if (Array.isArray(rects)) rects.length = 0;
  return g;
};

const parseCssNum = (raw: string, pctScale: number): number | null => {
  const s = raw.trim();
  const isPct = s.endsWith('%');
  const body = isPct ? s.slice(0, -1).trim() : s;
  const num = body ? Number(body) : Number.NaN;
  return Number.isFinite(num) ? (isPct ? (num / 100) * pctScale : num) : null;
};
const isOpaqueColor = (value: string | undefined | null): value is string => {
  const lower = value?.trim().toLowerCase() ?? '';
  if (!lower || NON_OPAQUE_RE.test(lower)) return false;
  if (/^#[0-9a-f]{4}$/.test(lower)) return lower[4] === 'f';
  if (/^#[0-9a-f]{8}$/.test(lower)) return lower.slice(7) === 'ff';
  const m =
    lower.match(/\/\s*([^)]+)\)$/) ??
    lower.match(/^(?:rgba?|hsla?)\([^,]+,[^,]+,[^,]+,\s*([^)]+)\)$/);
  return !m || (parseCssNum(m[1]!, 1) ?? 0) >= 1;
};
const parseRgbChannels = (color: string): Rgb | null => {
  const lower = color.trim().toLowerCase();
  if (/^#[0-9a-f]{3,4}$/.test(lower))
    return [1, 2, 3].map((i) => Number.parseInt(lower[i]! + lower[i]!, 16)) as Rgb;
  if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(lower))
    return [1, 3, 5].map((i) => Number.parseInt(lower.slice(i, i + 2), 16)) as Rgb;
  const m = lower.match(RGB_RE);
  if (!m) return null;
  const nums = m.slice(1, 4).map((t) => parseCssNum(t, 255));
  return nums.some((n) => n === null)
    ? null
    : (nums.map((n) => Math.max(0, Math.min(255, Math.round(n!)))) as Rgb);
};
const blendWhiteOverlay = (backdrop: string): string => {
  const ch = parseRgbChannels(backdrop);
  if (!ch) return backdrop;
  // CSS mix-blend-mode: overlay of white (Cs=1) over backdrop Cb: 2*Cb if Cb<=0.5 else 1.
  return `#${ch.map((c) => (c <= 127 ? Math.min(255, c * 2) : 255).toString(16).padStart(2, '0')).join('')}`;
};
const readDocBg = (doc?: Document | null, fallbackBg?: string): string => {
  try {
    const win = doc?.defaultView;
    const bodyBg = doc?.body ? win?.getComputedStyle(doc.body).backgroundColor : '';
    if (isOpaqueColor(bodyBg)) return bodyBg.trim();
    const docStyle = doc ? win?.getComputedStyle(doc.documentElement) : undefined;
    if (isOpaqueColor(docStyle?.backgroundColor)) return docStyle.backgroundColor.trim();
    const cssVarBg = docStyle?.getPropertyValue('--theme-bg-color');
    if (isOpaqueColor(cssVarBg)) return cssVarBg.trim();
  } catch {
    // Ignore cross-origin or detached document style read failures.
  }
  return isOpaqueColor(fallbackBg) ? fallbackBg.trim() : '#ffffff';
};

export const resolvePageMaskColor = (
  doc?: Document | null,
  fallbackBg?: string,
  unstyledPdf?: boolean,
  invertedPdf?: boolean,
  overlayDarkPdf?: boolean,
): string => {
  if (
    (unstyledPdf || invertedPdf || overlayDarkPdf) &&
    doc?.querySelector?.('.textLayer[data-main-rotation]')
  ) {
    return unstyledPdf
      ? '#ffffff'
      : invertedPdf
        ? '#000000'
        : blendWhiteOverlay(readDocBg(doc, fallbackBg));
  }
  return readDocBg(doc, fallbackBg);
};

const toEl = (node: Node): Element | null =>
  node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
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
  try {
    const root = doc.body ?? doc.documentElement;
    if (!root?.contains(activeRange.endContainer)) return null;
    const ahead = doc.createRange();
    ahead.setStart(activeRange.endContainer, activeRange.endOffset);
    if (visibleRange && root.contains(visibleRange.endContainer)) {
      if (ahead.compareBoundaryPoints(Range.END_TO_END, visibleRange) >= 0) return null;
      ahead.setEnd(visibleRange.endContainer, visibleRange.endOffset);
    } else {
      ahead.setEnd(root, root.childNodes.length);
    }
    return hasMaskableContent(ahead) ? ahead : null;
  } catch {
    return null;
  }
};

const getWebKitZoom = (doc: Document): number => {
  try {
    if (
      typeof navigator !== 'undefined' &&
      /^((?!chrome|android).)*AppleWebKit/i.test(navigator.userAgent) &&
      !(typeof window !== 'undefined' && 'chrome' in window)
    ) {
      const z = Number.parseFloat(
        doc.body ? (doc.defaultView ?? window).getComputedStyle(doc.body).zoom : '',
      );
      if (z > 0 && Number.isFinite(z)) return z;
    }
  } catch {
    // Ignore zoom read failures.
  }
  return 1.0;
};
const pageOfRect = (root: DOMRect, r: AheadMaskPageBounds): AheadMaskPageBounds | null => {
  if (!(root.width > 0 && root.height > 0)) return null;
  const left =
    root.left + Math.floor(((r.left + r.right) / 2 - root.left) / root.width) * root.width;
  const top =
    root.top + Math.floor(((r.top + r.bottom) / 2 - root.top) / root.height) * root.height;
  return { left, top, right: left + root.width, bottom: top + root.height };
};
const clampElRange = (doc: Document, el: Element, ahead: Range) => {
  const range = doc.createRange();
  range.selectNodeContents(el);
  let isPartial = false;
  if (range.compareBoundaryPoints(Range.START_TO_START, ahead) < 0) {
    range.setStart(ahead.startContainer, ahead.startOffset);
    isPartial = true;
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, ahead) > 0) {
    range.setEnd(ahead.endContainer, ahead.endOffset);
    isPartial = true;
  }
  return range.collapsed ? null : { range, isPartial };
};
const isLeafInRange = (range: Range, leaf: Element): boolean =>
  !(range.endContainer === leaf && range.endOffset === 0) &&
  range.intersectsNode(leaf) &&
  range.comparePoint(leaf, 0) === 0;
const hasOverlayerSplitContent = (doc: Document, range: Range): boolean => {
  try {
    if (range.collapsed) return false;
    const ancestorEl = toEl(range.commonAncestorContainer);
    if (ancestorEl?.closest?.(RUBY_SKIP_SEL)) return false;
    const root = ancestorEl ?? doc.body ?? doc.documentElement;
    if (!root) return false;
    const isFull =
      range.startContainer === root &&
      range.startOffset === 0 &&
      range.endContainer === root &&
      range.endOffset === root.childNodes.length;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as Element;
          if (el.matches?.(`${RUBY_SKIP_SEL}, video, canvas`)) return NodeFilter.FILTER_REJECT;
          return el.matches?.('img, svg') && (isFull || isLeafInRange(range, el))
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP;
        }
        const text = node as Text;
        if (!isFull && !range.intersectsNode(text)) return NodeFilter.FILTER_SKIP;
        const start = text === range.startContainer ? range.startOffset : 0;
        const end = text === range.endContainer ? range.endOffset : text.data.length;
        return end > start ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    return walker.nextNode() !== null;
  } catch {
    return true;
  }
};
const hasUnreadBaseText = (
  doc: Document,
  container: Element,
  active: Range,
  beforeEl?: Element,
): boolean => {
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    const unread = node === active.endContainer ? node.data.slice(active.endOffset) : node.data;
    if (!unread.trim() || node.parentElement?.closest(RUBY_SKIP_SEL)) continue;
    if (active.comparePoint(node, node.data.length) <= 0) continue;
    if (!beforeEl || node.compareDocumentPosition(beforeEl) & Node.DOCUMENT_POSITION_FOLLOWING)
      return true;
  }
  return false;
};
const isActiveRubyAnnotation = (doc: Document, el: Element, active: Range): boolean => {
  const owningRuby = el.closest('ruby');
  if (!owningRuby?.contains(active.endContainer) || !el.closest('rt, rtc')) return false;
  // Grouped HTML5 ruby: pair <rt> with <rb> by index when counts align.
  const rbs = Array.from(owningRuby.querySelectorAll('rb')).filter(
    (rb) => rb.closest('ruby') === owningRuby,
  );
  const rtc = el.closest('rtc');
  const rts = Array.from((rtc ?? owningRuby).querySelectorAll('rt')).filter((rt) =>
    rtc ? rt.closest('rtc') === rtc : rt.closest('ruby, rtc') === owningRuby,
  );
  if (rbs.length > 0 && rbs.length === rts.length) {
    const idx = rts.indexOf(el.closest('rt') as HTMLElement);
    if (idx !== -1) return !hasUnreadBaseText(doc, rbs[idx]!, active);
  }
  return !hasUnreadBaseText(doc, owningRuby, active, el);
};

export const collectRubyAnnotationRects = (
  doc: Document,
  aheadRange: Range,
  activeRange?: Range | null,
): AheadMaskRect[] => {
  try {
    const ancestorEl = toEl(aheadRange.commonAncestorContainer);
    const rawStart =
      aheadRange.startContainer.nodeType === Node.ELEMENT_NODE
        ? (aheadRange.startContainer.childNodes[aheadRange.startOffset] ??
          aheadRange.startContainer)
        : aheadRange.startContainer;
    const startEl = toEl(rawStart);
    const enclosingGraphic =
      ancestorEl?.closest?.('svg, math') ?? startEl?.closest?.('svg, math') ?? null;
    if (!doc.querySelector(RUBY_INERT_SEL) && !enclosingGraphic) return [];

    const hasActiveRuby = Boolean(activeRange && toEl(activeRange.endContainer)?.closest?.('ruby'));
    const isActive =
      hasActiveRuby && activeRange
        ? (el: Element) => isActiveRubyAnnotation(doc, el, activeRange)
        : () => false;
    const directExcluded = ancestorEl?.closest?.(RUBY_INERT_SEL) ?? null;
    const matched: Element[] = [];
    if (directExcluded) {
      if (!isActive(directExcluded)) matched.push(directExcluded);
    } else {
      const root = ancestorEl ?? doc.body ?? doc.documentElement;
      if (!root) return [];
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
        acceptNode: (node) => {
          if (aheadRange.comparePoint(node, 0) > 0 || !aheadRange.intersectsNode(node))
            return NodeFilter.FILTER_REJECT;
          const el = node as Element;
          if (el.tagName.toLowerCase() === 'rtc' && el.querySelector('rt') !== null)
            return NodeFilter.FILTER_SKIP;
          if (!el.matches?.(RUBY_INERT_SEL)) return NodeFilter.FILTER_SKIP;
          return isActive(el) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        },
      });
      const enclosing = startEl?.closest?.(RUBY_INERT_SEL);
      const startNode =
        enclosing && root.contains(enclosing) && enclosing !== root ? enclosing : rawStart;
      if (startNode && root.contains(startNode) && startNode !== root) {
        let before: Node | null = startNode.previousSibling;
        while (before?.lastChild) before = before.lastChild;
        walker.currentNode = before ?? startNode.parentNode ?? root;
      }
      let node: Element | null;
      while ((node = walker.nextNode() as Element | null)) {
        if (!matched[matched.length - 1]?.contains(node)) matched.push(node);
      }
    }

    const extraLeaves: Element[] = [];
    if (
      enclosingGraphic &&
      !directExcluded?.contains(enclosingGraphic) &&
      !matched.some((m) => m === enclosingGraphic || m.contains(enclosingGraphic))
    ) {
      for (const leaf of enclosingGraphic.querySelectorAll(GRAPHIC_LEAF_SEL)) {
        if (isLeafInRange(aheadRange, leaf)) extraLeaves.push(leaf);
      }
    }

    const docEl = doc.documentElement;
    if (!docEl || (matched.length === 0 && extraLeaves.length === 0)) return [];
    const zoom = getWebKitZoom(doc);
    const rootRect = docEl.getBoundingClientRect();
    const rects: AheadMaskRect[] = [];
    const emit = (src: DOMRectList | DOMRect[]) => {
      for (const r of src) {
        if (!(r.width > 0 && r.height > 0)) continue;
        const left = r.left * zoom;
        const top = r.top * zoom;
        const right = r.right * zoom;
        const bottom = r.bottom * zoom;
        const s = { left, top, right, bottom, width: right - left, height: bottom - top };
        rects.push({ ...s, page: pageOfRect(rootRect, s) });
      }
    };

    for (const el of matched) {
      if (aheadRange.endContainer === el && aheadRange.endOffset === 0) continue;
      if (el.childNodes.length === 0) {
        emit(el.getClientRects());
        continue;
      }
      const clamped = clampElRange(doc, el, aheadRange);
      if (!clamped) continue;
      if (el.matches?.(MEDIA_SEL)) {
        if ((el.textContent?.trim() ?? '') === '' && el.children.length === 0) {
          emit(el.getClientRects());
          continue;
        }
        const leaves = Array.from(el.querySelectorAll(GRAPHIC_LEAF_SEL));
        if (
          !clamped.range.toString().trim() &&
          !leaves.some((l) => isLeafInRange(clamped.range, l))
        )
          continue;
        if (clamped.isPartial && /^(?:svg|math)$/i.test(el.tagName)) {
          emit(clamped.range.getClientRects());
          for (const l of leaves) if (isLeafInRange(aheadRange, l)) emit(l.getClientRects());
        } else {
          emit(el.getClientRects());
        }
      } else if (hasMaskableContent(clamped.range)) {
        emit(clamped.range.getClientRects());
      }
    }
    for (const leaf of extraLeaves) emit(leaf.getClientRects());
    return rects;
  } catch {
    return [];
  }
};

const fullMaskColorCache = new WeakMap<AheadMaskOverlayer, Map<string, string>>();
const clearCachedColor = (ol: AheadMaskOverlayer, key: string) => {
  const map = fullMaskColorCache.get(ol);
  if (!map) return;
  map.delete(key);
  if (map.size === 0) fullMaskColorCache.delete(ol);
};
const removeMask = (ol: AheadMaskOverlayer, key: string) => {
  clearCachedColor(ol, key);
  ol.remove(key);
};
const addRangeMask = (
  ol: AheadMaskOverlayer,
  doc: Document,
  range: Range,
  color: string,
  key: string,
  activeRange?: Range | null,
): boolean => {
  const skipRangeRects = !hasOverlayerSplitContent(doc, range);
  let cachedExtra: AheadMaskRect[] | null = null;
  if (skipRangeRects) {
    cachedExtra = collectRubyAnnotationRects(doc, range, activeRange);
    if (cachedExtra.length === 0) return false;
  }
  ol.add(key, range, drawAheadMask, {
    color,
    ...(skipRangeRects ? { skipRangeRects: true } : {}),
    getExtraRects: () => {
      const first = cachedExtra;
      cachedExtra = null;
      return first ?? collectRubyAnnotationRects(doc, range, activeRange);
    },
  });
  return true;
};
const maskFullDocument = (ol: AheadMaskOverlayer, doc: Document, color: string, key: string) => {
  if (fullMaskColorCache.get(ol)?.get(key) === color) return;
  const root = doc.body ?? doc.documentElement;
  if (!root) return;
  try {
    const fullRange = doc.createRange();
    fullRange.selectNodeContents(root);
    if (!hasMaskableContent(fullRange) || !addRangeMask(ol, doc, fullRange, color, key)) {
      removeMask(ol, key);
      return;
    }
    let map = fullMaskColorCache.get(ol);
    if (!map) fullMaskColorCache.set(ol, (map = new Map()));
    map.set(key, color);
  } catch {
    removeMask(ol, key);
  }
};

export const applyAheadMask = (
  view: AheadMaskView,
  activeRange: Range,
  activeSectionIndex: number,
  fallbackBg?: string,
  optionsOrVisibleRange?: Range | null | ApplyAheadMaskOptions,
  key?: string,
): void => {
  const opts: ApplyAheadMaskOptions =
    optionsOrVisibleRange && !('endContainer' in optionsOrVisibleRange)
      ? optionsOrVisibleRange
      : { visibleRange: optionsOrVisibleRange as Range | null | undefined };
  const maskKey = key ?? opts.key ?? AHEAD_MASK_KEY;
  const contents = view.renderer.getContents();
  const activeContent = contents.find(
    (c) =>
      c.index === activeSectionIndex &&
      Boolean((c.doc?.body ?? c.doc?.documentElement)?.contains(activeRange.endContainer)),
  );
  const activeFrame = activeContent?.doc?.defaultView?.frameElement ?? null;
  const { unstyledPdf, invertedPdf, overlayDarkPdf, visibleRange } = opts;
  let seenActiveDoc = false;

  for (const content of contents) {
    const ol = content.overlayer as AheadMaskOverlayer | undefined;
    const { doc, index } = content;
    if (!ol || !doc || index === undefined) continue;
    if (index < activeSectionIndex) {
      removeMask(ol, maskKey);
      continue;
    }
    const color = resolvePageMaskColor(doc, fallbackBg, unstyledPdf, invertedPdf, overlayDarkPdf);
    if (index > activeSectionIndex) {
      maskFullDocument(ol, doc, color, maskKey);
      continue;
    }
    if (content === activeContent) {
      seenActiveDoc = true;
      clearCachedColor(ol, maskKey);
      const ahead = buildAheadRange(doc, activeRange, visibleRange);
      if (!ahead || !addRangeMask(ol, doc, ahead, color, maskKey, activeRange)) ol.remove(maskKey);
      continue;
    }
    // Large sections split into chunk docs share a spine index; use DOM frame order when available.
    const chunkFrame = doc.defaultView?.frameElement ?? null;
    let isAfter = seenActiveDoc;
    if (activeFrame && chunkFrame) {
      const pos = activeFrame.compareDocumentPosition(chunkFrame);
      if ((pos & Node.DOCUMENT_POSITION_DISCONNECTED) === 0)
        isAfter = (pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    }
    if (isAfter) maskFullDocument(ol, doc, color, maskKey);
    else removeMask(ol, maskKey);
  }
};

export const clearAheadMask = (view: AheadMaskView, key: string = AHEAD_MASK_KEY): void => {
  for (const content of view.renderer.getContents()) {
    const ol = content.overlayer as AheadMaskOverlayer | undefined;
    if (ol) removeMask(ol, key);
  }
};
