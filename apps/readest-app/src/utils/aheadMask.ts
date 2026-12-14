export const AHEAD_MASK_KEY = 'ahead-mask';

export interface AheadMaskPageBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface AheadMaskRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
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
  renderer: {
    getContents: () => AheadMaskContent[];
  };
}

export interface ApplyAheadMaskOptions {
  visibleRange?: Range | null;
  unstyledPdf?: boolean;
  invertedPdf?: boolean;
  overlayDarkPdf?: boolean;
  key?: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const RUBY_AND_INERT_SELECTOR = 'rt, rtc, canvas, video, math:empty, [cfi-inert]';
const MEDIA_MASK_SELECTOR = 'img, svg, canvas, video, math';
const NON_TEXT_MASK_SELECTOR =
  'img, svg, canvas, video, math, rt, rtc, path, rect, circle, ellipse, line, polyline, polygon, use, image, mspace, [cfi-inert]';
const NON_COLOR_KEYWORDS = new Set([
  'transparent',
  'none',
  'initial',
  'inherit',
  'unset',
  'revert',
  'revert-layer',
  'currentcolor',
]);

export const drawAheadMask = (
  rects: AheadMaskRect[],
  options: AheadMaskDrawOptions = {},
): SVGElement => {
  const { color = '#ffffff', opacity = 1, extraRects = [], getExtraRects } = options;
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('fill', color);
  g.style.opacity = String(opacity);

  const resolvedExtra = getExtraRects ? getExtraRects() : extraRects;
  const baseRects = options.skipRangeRects ? [] : rects;
  const allRects = resolvedExtra.length > 0 ? [...baseRects, ...resolvedExtra] : baseRects;
  for (const rect of allRects) {
    let x = rect.left;
    let y = rect.top;
    let w = rect.width;
    let h = rect.height;

    if (rect.page) {
      const right = Math.min(x + w, rect.page.right);
      const bottom = Math.min(y + h, rect.page.bottom);
      x = Math.max(x, rect.page.left);
      y = Math.max(y, rect.page.top);
      w = right - x;
      h = bottom - y;
    }

    if (!(w > 0 && h > 0)) continue;

    const el = document.createElementNS(SVG_NS, 'rect');
    el.setAttribute('x', String(x));
    el.setAttribute('y', String(y));
    el.setAttribute('width', String(w));
    el.setAttribute('height', String(h));
    g.append(el);
  }

  // Clear Overlayer's hit-test rect list and disable pointer events so the
  // ahead mask never triggers pointer cursors or intercepts annotation clicks.
  g.style.pointerEvents = 'none';
  if (Array.isArray(rects)) rects.length = 0;

  return g;
};

const parseStrictNumber = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
};

const parseAlphaToken = (token: string): number | null => {
  const trimmed = token.trim();
  if (trimmed.endsWith('%')) {
    const pct = parseStrictNumber(trimmed.slice(0, -1));
    return pct === null ? null : pct / 100;
  }
  return parseStrictNumber(trimmed);
};

const CSS_DYNAMIC_COLOR_FN_RE =
  /\b(?:calc|min|max|clamp|abs|sign|round|mod|rem|sin|cos|tan|asin|acos|atan|atan2|pow|sqrt|hypot|log|exp|env)\(/;

const isOpaqueColor = (value: string | undefined | null): value is string => {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    NON_COLOR_KEYWORDS.has(lower) ||
    lower.includes('var(') ||
    CSS_DYNAMIC_COLOR_FN_RE.test(lower) ||
    lower.startsWith('color-mix(') ||
    lower.startsWith('light-dark(') ||
    /\bfrom\b/.test(lower)
  ) {
    return false;
  }

  // Reject 4-digit (#rgba) and 8-digit (#rrggbbaa) hex colors with alpha < 1.
  if (/^#[0-9a-f]{4}$/.test(lower)) {
    return lower[4] === 'f';
  }
  if (/^#[0-9a-f]{8}$/.test(lower)) {
    return lower.slice(7, 9) === 'ff';
  }

  // Reject functional colors with an alpha channel < 1:
  // rgba(r, g, b, a), rgb(r, g, b, a), hsla(h, s, l, a), hsl(h, s, l, a),
  // rgb(r g b / a), hsl(h s l / a), etc.
  const slashMatch = lower.match(/\/\s*([^)]+)\)$/);
  if (slashMatch) {
    const alpha = parseAlphaToken(slashMatch[1]!);
    return alpha !== null && alpha >= 1;
  }
  const commaAlphaMatch = lower.match(/^(?:rgba?|hsla?)\([^,]+,[^,]+,[^,]+,\s*([^)]+)\)$/);
  if (commaAlphaMatch) {
    const alpha = parseAlphaToken(commaAlphaMatch[1]!);
    return alpha !== null && alpha >= 1;
  }

  return true;
};

const parseRgbChannel = (token: string): number | null => {
  const trimmed = token.trim();
  if (trimmed.endsWith('%')) {
    const pct = parseStrictNumber(trimmed.slice(0, -1));
    if (pct === null) return null;
    return Math.max(0, Math.min(255, Math.round((pct / 100) * 255)));
  }
  const num = parseStrictNumber(trimmed);
  if (num === null) return null;
  return Math.max(0, Math.min(255, Math.round(num)));
};

const parseRgbChannels = (color: string): [number, number, number] | null => {
  const trimmed = color.trim().toLowerCase();
  if (/^#[0-9a-f]{3,4}$/.test(trimmed)) {
    return [
      Number.parseInt(trimmed[1]! + trimmed[1]!, 16),
      Number.parseInt(trimmed[2]! + trimmed[2]!, 16),
      Number.parseInt(trimmed[3]! + trimmed[3]!, 16),
    ];
  }
  if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(trimmed)) {
    return [
      Number.parseInt(trimmed.slice(1, 3), 16),
      Number.parseInt(trimmed.slice(3, 5), 16),
      Number.parseInt(trimmed.slice(5, 7), 16),
    ];
  }
  const rgbMatch = trimmed.match(
    /^rgba?\(\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)%?)\s*[,\s]\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)%?)\s*[,\s]\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)%?)/,
  );
  if (rgbMatch) {
    const r = parseRgbChannel(rgbMatch[1]!);
    const g = parseRgbChannel(rgbMatch[2]!);
    const b = parseRgbChannel(rgbMatch[3]!);
    if (r !== null && g !== null && b !== null) {
      return [r, g, b];
    }
  }
  return null;
};

const blendWhiteOverlay = (backdrop: string): string => {
  const channels = parseRgbChannels(backdrop);
  if (!channels) return backdrop;
  const toHex = (c: number) => {
    // CSS mix-blend-mode: overlay of white (Cs=1) over backdrop Cb:
    // 2 * Cb if Cb <= 0.5 (c <= 127), else 1 (255).
    const blended = c <= 127 ? Math.min(255, c * 2) : 255;
    return blended.toString(16).padStart(2, '0');
  };
  return `#${toHex(channels[0])}${toHex(channels[1])}${toHex(channels[2])}`;
};

const readDocBackgroundColor = (doc?: Document | null, fallbackBg?: string): string => {
  if (doc) {
    try {
      const win = doc.defaultView;
      const bodyBg = doc.body ? win?.getComputedStyle(doc.body).backgroundColor : '';
      if (isOpaqueColor(bodyBg)) return bodyBg.trim();
      const docStyle = win?.getComputedStyle(doc.documentElement);
      const docBg = docStyle?.backgroundColor;
      if (isOpaqueColor(docBg)) return docBg.trim();
      const cssVarBg = docStyle?.getPropertyValue('--theme-bg-color');
      if (isOpaqueColor(cssVarBg)) return cssVarBg.trim();
    } catch {
      // Ignore cross-origin or detached document style read failures.
    }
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
    // Pre-paginated PDFs paint an opaque white (unstyled), black (CSS-inverted dark),
    // or mix-blend-mode: overlay (dark overrideColor without invert) canvas over body.
    if (unstyledPdf) return '#ffffff';
    if (invertedPdf) return '#000000';
    if (overlayDarkPdf) {
      return blendWhiteOverlay(readDocBackgroundColor(doc, fallbackBg));
    }
  }
  return readDocBackgroundColor(doc, fallbackBg);
};

const hasMaskableContent = (range: Range): boolean => {
  if (range.collapsed) return false;
  if (range.toString().length > 0) return true;
  try {
    const fragment = range.cloneContents();
    return fragment.querySelector(NON_TEXT_MASK_SELECTOR) !== null;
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
    if (!root || !root.contains(activeRange.endContainer)) return null;

    const ahead = doc.createRange();
    ahead.setStart(activeRange.endContainer, activeRange.endOffset);

    if (visibleRange && root.contains(visibleRange.endContainer)) {
      if (ahead.compareBoundaryPoints(Range.END_TO_END, visibleRange) < 0) {
        ahead.setEnd(visibleRange.endContainer, visibleRange.endOffset);
      } else {
        return null;
      }
    } else {
      ahead.setEnd(root, root.childNodes.length);
    }

    if (!hasMaskableContent(ahead)) return null;
    return ahead;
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
      const win = doc.defaultView ?? window;
      const zoomStr = doc.body ? win.getComputedStyle(doc.body).zoom : '';
      const parsed = Number.parseFloat(zoomStr);
      if (parsed > 0 && Number.isFinite(parsed)) return parsed;
    }
  } catch {
    // Ignore zoom read failures.
  }
  return 1.0;
};

const pageOfRect = (
  rootRect: DOMRect,
  rect: { left: number; top: number; right: number; bottom: number },
): AheadMaskPageBounds | null => {
  if (!(rootRect.width > 0 && rootRect.height > 0)) return null;
  const x =
    rootRect.left +
    Math.floor(((rect.left + rect.right) / 2 - rootRect.left) / rootRect.width) * rootRect.width;
  const y =
    rootRect.top +
    Math.floor(((rect.top + rect.bottom) / 2 - rootRect.top) / rootRect.height) * rootRect.height;
  return { left: x, top: y, right: x + rootRect.width, bottom: y + rootRect.height };
};

const GRAPHIC_OR_MATH_LEAF_SELECTOR =
  'img, svg, canvas, video, math, source, track, path, rect, circle, ellipse, line, polyline, polygon, use, image, mspace';

const isGraphicLeafInRange = (range: Range, leaf: Element): boolean => {
  if (range.endContainer === leaf && range.endOffset === 0) return false;
  return range.intersectsNode(leaf) && range.comparePoint(leaf, 0) === 0;
};

const hasOverlayerSplitContent = (doc: Document, range: Range): boolean => {
  try {
    if (range.collapsed) return false;
    const ancestor = range.commonAncestorContainer;
    const ancestorEl =
      ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
    if (ancestorEl?.closest?.('rt, rp, rtc, [cfi-inert]')) return false;
    const root = ancestorEl ?? doc.body ?? doc.documentElement;
    if (!root) return false;

    const isFullRoot =
      range.startContainer === root &&
      range.startOffset === 0 &&
      range.endContainer === root &&
      range.endOffset === root.childNodes.length;

    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as Element;
          if (el.matches?.('rt, rp, rtc, video, canvas, [cfi-inert]'))
            return NodeFilter.FILTER_REJECT;
          if (el.matches?.('img, svg')) {
            return isFullRoot || isGraphicLeafInRange(range, el)
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_SKIP;
          }
          return NodeFilter.FILTER_SKIP;
        }
        const text = node as Text;
        if (!isFullRoot && !range.intersectsNode(text)) return NodeFilter.FILTER_SKIP;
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

const getActiveRubyElement = (activeRange?: Range | null): Element | null => {
  if (!activeRange) return null;
  const endNode = activeRange.endContainer;
  const endEl =
    endNode.nodeType === Node.ELEMENT_NODE ? (endNode as Element) : endNode.parentElement;
  return endEl?.closest?.('ruby') ?? null;
};

const hasUnreadBaseTextInContainer = (
  doc: Document,
  container: Element,
  activeRange: Range,
): boolean => {
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const unread =
      node === activeRange.endContainer ? node.data.slice(activeRange.endOffset) : node.data;
    if (!unread.trim()) continue;
    if (node.parentElement?.closest('rt, rtc, rp, [cfi-inert]')) continue;
    if (activeRange.comparePoint(node, node.data.length) > 0) {
      return true;
    }
  }
  return false;
};

const isAnnotationForActiveRubyBase = (
  doc: Document,
  activeRuby: Element,
  annotationEl: Element,
  activeRange: Range,
): boolean => {
  if (!activeRuby.contains(annotationEl)) return false;
  if (!annotationEl.closest('rt, rtc')) return false;
  // Grouped HTML5 ruby (<ruby><rb>漢</rb><rb>字</rb><rt>かん</rt><rt>じ</rt></ruby>):
  // pair <rt> elements with their corresponding <rb> base by index when counts align.
  const rbs = Array.from(activeRuby.querySelectorAll('rb')).filter(
    (rb) => rb.closest('ruby') === activeRuby,
  );
  const rtcEl = annotationEl.closest('rtc');
  const rts = rtcEl
    ? Array.from(rtcEl.querySelectorAll('rt')).filter((rt) => rt.closest('rtc') === rtcEl)
    : Array.from(activeRuby.querySelectorAll('rt')).filter(
        (rt) => rt.closest('ruby, rtc') === activeRuby,
      );
  if (rbs.length > 0 && rbs.length === rts.length) {
    const rtEl = annotationEl.closest('rt');
    const rtIndex = rtEl ? rts.indexOf(rtEl) : -1;
    if (rtIndex !== -1) {
      return !hasUnreadBaseTextInContainer(doc, rbs[rtIndex]!, activeRange);
    }
  }
  // Check whether any non-whitespace base text inside activeRuby lies strictly
  // between activeRange.end and annotationEl (e.g. compound <ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>).
  const walker = doc.createTreeWalker(activeRuby, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const unread =
      node === activeRange.endContainer ? node.data.slice(activeRange.endOffset) : node.data;
    if (!unread.trim()) continue;
    if (node.parentElement?.closest('rt, rtc, rp, [cfi-inert]')) continue;
    if (activeRange.comparePoint(node, node.data.length) <= 0) continue;
    if (node.compareDocumentPosition(annotationEl) & Node.DOCUMENT_POSITION_FOLLOWING) {
      return false;
    }
  }
  return true;
};

export const collectRubyAnnotationRects = (
  doc: Document,
  aheadRange: Range,
  activeRange?: Range | null,
): AheadMaskRect[] => {
  try {
    const ancestor = aheadRange.commonAncestorContainer;
    const ancestorEl =
      ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
    const rawStart =
      aheadRange.startContainer.nodeType === Node.ELEMENT_NODE
        ? (aheadRange.startContainer.childNodes[aheadRange.startOffset] ??
          aheadRange.startContainer)
        : aheadRange.startContainer;
    const startEl =
      rawStart.nodeType === Node.ELEMENT_NODE ? (rawStart as Element) : rawStart.parentElement;
    const enclosingGraphic =
      ancestorEl?.closest?.('svg, math') ?? startEl?.closest?.('svg, math') ?? null;
    if (!doc.querySelector(RUBY_AND_INERT_SELECTOR) && !enclosingGraphic) return [];

    const activeRuby = getActiveRubyElement(activeRange);
    const directExcluded = ancestorEl?.closest?.(RUBY_AND_INERT_SELECTOR) ?? null;

    const matchedElements: Element[] = [];
    if (directExcluded) {
      if (
        !(
          activeRuby &&
          activeRange &&
          isAnnotationForActiveRubyBase(doc, activeRuby, directExcluded, activeRange)
        )
      ) {
        matchedElements.push(directExcluded);
      }
    } else {
      const root = ancestorEl ?? doc.body ?? doc.documentElement;
      if (!root) return [];

      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
        acceptNode: (node) => {
          if (aheadRange.comparePoint(node, 0) > 0) return NodeFilter.FILTER_REJECT;
          if (!aheadRange.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
          const el = node as Element;
          if (el.tagName.toLowerCase() === 'rtc' && el.querySelector('rt') !== null) {
            return NodeFilter.FILTER_SKIP;
          }
          if (!el.matches?.(RUBY_AND_INERT_SELECTOR)) return NodeFilter.FILTER_SKIP;
          if (
            activeRuby &&
            activeRange &&
            isAnnotationForActiveRubyBase(doc, activeRuby, el, activeRange)
          ) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });

      const enclosing = startEl?.closest?.(RUBY_AND_INERT_SELECTOR);
      const startNode =
        enclosing && root.contains(enclosing) && enclosing !== root ? enclosing : rawStart;
      if (startNode && root.contains(startNode) && startNode !== root) {
        let before: Node | null = startNode.previousSibling;
        if (before) {
          while (before.lastChild) before = before.lastChild;
        }
        walker.currentNode = before ?? startNode.parentNode ?? root;
      }

      for (
        let node = walker.nextNode() as Element | null;
        node;
        node = walker.nextNode() as Element | null
      ) {
        const lastMatched = matchedElements[matchedElements.length - 1];
        if (lastMatched?.contains(node)) continue;
        matchedElements.push(node);
      }
    }

    const extraPartialLeaves: Element[] = [];
    if (
      enclosingGraphic &&
      !directExcluded?.contains(enclosingGraphic) &&
      !matchedElements.some((m) => m === enclosingGraphic || m.contains(enclosingGraphic))
    ) {
      for (const leaf of enclosingGraphic.querySelectorAll(GRAPHIC_OR_MATH_LEAF_SELECTOR)) {
        if (isGraphicLeafInRange(aheadRange, leaf)) {
          extraPartialLeaves.push(leaf);
        }
      }
    }

    if (matchedElements.length === 0 && extraPartialLeaves.length === 0) return [];

    const docEl = doc.documentElement;
    if (!docEl) return [];
    const zoom = getWebKitZoom(doc);
    const rootRect = docEl.getBoundingClientRect();
    const rects: AheadMaskRect[] = [];

    for (const el of matchedElements) {
      let sourceRects: DOMRect[] = [];
      if (el.matches?.(MEDIA_MASK_SELECTOR)) {
        if (aheadRange.endContainer === el && aheadRange.endOffset === 0) continue;
        const isEmptyOrCommentOnly =
          (el.textContent?.trim() ?? '') === '' && el.children.length === 0;
        if (isEmptyOrCommentOnly) {
          if (el.childNodes.length > 0) {
            const subRange = doc.createRange();
            subRange.selectNodeContents(el);
            if (subRange.compareBoundaryPoints(Range.START_TO_START, aheadRange) < 0) {
              subRange.setStart(aheadRange.startContainer, aheadRange.startOffset);
            }
            if (subRange.compareBoundaryPoints(Range.END_TO_END, aheadRange) > 0) {
              subRange.setEnd(aheadRange.endContainer, aheadRange.endOffset);
            }
            if (subRange.collapsed) continue;
          }
          sourceRects = Array.from(el.getClientRects());
        } else {
          const fullElRange = doc.createRange();
          fullElRange.selectNodeContents(el);
          const subRange = fullElRange.cloneRange();
          if (subRange.compareBoundaryPoints(Range.START_TO_START, aheadRange) < 0) {
            subRange.setStart(aheadRange.startContainer, aheadRange.startOffset);
          }
          if (subRange.compareBoundaryPoints(Range.END_TO_END, aheadRange) > 0) {
            subRange.setEnd(aheadRange.endContainer, aheadRange.endOffset);
          }
          if (subRange.collapsed) continue;
          const hasUnreadText = subRange.toString().trim().length > 0;
          const graphicLeaves = Array.from(el.querySelectorAll(GRAPHIC_OR_MATH_LEAF_SELECTOR));
          const hasUnreadGraphic = graphicLeaves.some((leaf) =>
            isGraphicLeafInRange(subRange, leaf),
          );
          if (!hasUnreadText && !hasUnreadGraphic) continue;

          const isPartialSubRange =
            subRange.compareBoundaryPoints(Range.START_TO_START, fullElRange) > 0 ||
            subRange.compareBoundaryPoints(Range.END_TO_END, fullElRange) < 0;
          const tag = el.tagName.toLowerCase();
          if ((tag === 'svg' || tag === 'math') && isPartialSubRange) {
            sourceRects = Array.from(subRange.getClientRects());
            for (const leaf of graphicLeaves) {
              if (!isGraphicLeafInRange(aheadRange, leaf)) continue;
              sourceRects.push(...Array.from(leaf.getClientRects()));
            }
          } else {
            sourceRects = Array.from(el.getClientRects());
          }
        }
      } else if (el.childNodes.length === 0) {
        if (aheadRange.endContainer === el && aheadRange.endOffset === 0) continue;
        // Void/childless inert elements have no inner content range.
        sourceRects = Array.from(el.getClientRects());
      } else {
        const subRange = doc.createRange();
        subRange.selectNodeContents(el);
        if (subRange.compareBoundaryPoints(Range.START_TO_START, aheadRange) < 0) {
          subRange.setStart(aheadRange.startContainer, aheadRange.startOffset);
        }
        if (subRange.compareBoundaryPoints(Range.END_TO_END, aheadRange) > 0) {
          subRange.setEnd(aheadRange.endContainer, aheadRange.endOffset);
        }
        if (subRange.collapsed) continue;
        if (!hasMaskableContent(subRange)) continue;
        sourceRects = Array.from(subRange.getClientRects());
      }

      for (const r of sourceRects) {
        if (!(r.width > 0 && r.height > 0)) continue;
        const scaled = {
          left: r.left * zoom,
          top: r.top * zoom,
          right: r.right * zoom,
          bottom: r.bottom * zoom,
          width: (r.right - r.left) * zoom,
          height: (r.bottom - r.top) * zoom,
        };
        rects.push({
          ...scaled,
          page: pageOfRect(rootRect, scaled),
        });
      }
    }
    for (const leaf of extraPartialLeaves) {
      for (const r of leaf.getClientRects()) {
        if (!(r.width > 0 && r.height > 0)) continue;
        const scaled = {
          left: r.left * zoom,
          top: r.top * zoom,
          right: r.right * zoom,
          bottom: r.bottom * zoom,
          width: (r.right - r.left) * zoom,
          height: (r.bottom - r.top) * zoom,
        };
        rects.push({
          ...scaled,
          page: pageOfRect(rootRect, scaled),
        });
      }
    }
    return rects;
  } catch {
    return [];
  }
};

const fullMaskColorCache = new WeakMap<AheadMaskOverlayer, Map<string, string>>();

const getFullMaskColor = (overlayer: AheadMaskOverlayer, key: string): string | undefined =>
  fullMaskColorCache.get(overlayer)?.get(key);

const setFullMaskColor = (overlayer: AheadMaskOverlayer, key: string, color: string): void => {
  let map = fullMaskColorCache.get(overlayer);
  if (!map) {
    map = new Map<string, string>();
    fullMaskColorCache.set(overlayer, map);
  }
  map.set(key, color);
};

const deleteFullMaskColor = (overlayer: AheadMaskOverlayer, key: string): void => {
  const map = fullMaskColorCache.get(overlayer);
  if (!map) return;
  map.delete(key);
  if (map.size === 0) fullMaskColorCache.delete(overlayer);
};

const maskFullDocument = (
  overlayer: AheadMaskOverlayer,
  doc: Document,
  maskColor: string,
  maskKey: string,
): void => {
  if (getFullMaskColor(overlayer, maskKey) === maskColor) return;
  const root = doc.body ?? doc.documentElement;
  if (!root) return;
  try {
    const fullRange = doc.createRange();
    fullRange.selectNodeContents(root);
    if (!hasMaskableContent(fullRange)) {
      deleteFullMaskColor(overlayer, maskKey);
      overlayer.remove(maskKey);
      return;
    }
    const skipRangeRects = !hasOverlayerSplitContent(doc, fullRange);
    let cachedExtraRects: AheadMaskRect[] | null = null;
    if (skipRangeRects) {
      cachedExtraRects = collectRubyAnnotationRects(doc, fullRange);
      if (cachedExtraRects.length === 0) {
        deleteFullMaskColor(overlayer, maskKey);
        overlayer.remove(maskKey);
        return;
      }
    }
    overlayer.add(maskKey, fullRange, drawAheadMask, {
      color: maskColor,
      ...(skipRangeRects ? { skipRangeRects: true } : {}),
      getExtraRects: () => {
        if (cachedExtraRects !== null) {
          const first = cachedExtraRects;
          cachedExtraRects = null;
          return first;
        }
        return collectRubyAnnotationRects(doc, fullRange);
      },
    });
    setFullMaskColor(overlayer, maskKey, maskColor);
  } catch {
    deleteFullMaskColor(overlayer, maskKey);
    overlayer.remove(maskKey);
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
  const options: ApplyAheadMaskOptions =
    optionsOrVisibleRange && !('endContainer' in optionsOrVisibleRange)
      ? optionsOrVisibleRange
      : { visibleRange: optionsOrVisibleRange as Range | null | undefined };
  const maskKey = key ?? options.key ?? AHEAD_MASK_KEY;

  const contents = view.renderer.getContents();
  const activeContent = contents.find((c) => {
    if (c.index !== activeSectionIndex || !c.doc) return false;
    const root = c.doc.body ?? c.doc.documentElement;
    return !!root?.contains(activeRange.endContainer);
  });
  const activeFrame = activeContent?.doc?.defaultView?.frameElement ?? null;
  let seenActiveDoc = false;

  for (const content of contents) {
    const overlayer = content.overlayer as AheadMaskOverlayer | undefined;
    const { doc, index } = content;
    if (!overlayer || !doc || index === undefined) continue;

    if (index < activeSectionIndex) {
      deleteFullMaskColor(overlayer, maskKey);
      overlayer.remove(maskKey);
      continue;
    }

    const maskColor = resolvePageMaskColor(
      doc,
      fallbackBg,
      options.unstyledPdf,
      options.invertedPdf,
      options.overlayDarkPdf,
    );

    if (index === activeSectionIndex) {
      if (content === activeContent) {
        seenActiveDoc = true;
        deleteFullMaskColor(overlayer, maskKey);
        const aheadRange = buildAheadRange(doc, activeRange, options.visibleRange);
        if (!aheadRange) {
          overlayer.remove(maskKey);
          continue;
        }
        const skipRangeRects = !hasOverlayerSplitContent(doc, aheadRange);
        let cachedExtraRects: AheadMaskRect[] | null = null;
        if (skipRangeRects) {
          cachedExtraRects = collectRubyAnnotationRects(doc, aheadRange, activeRange);
          if (cachedExtraRects.length === 0) {
            overlayer.remove(maskKey);
            continue;
          }
        }
        overlayer.add(maskKey, aheadRange, drawAheadMask, {
          color: maskColor,
          ...(skipRangeRects ? { skipRangeRects: true } : {}),
          getExtraRects: () => {
            if (cachedExtraRects !== null) {
              const first = cachedExtraRects;
              cachedExtraRects = null;
              return first;
            }
            return collectRubyAnnotationRects(doc, aheadRange, activeRange);
          },
        });
        continue;
      }

      // Large sections can be split into multiple chunk documents sharing the same spine index,
      // and paginator.getContents() splices the primary chunk to the front. Use DOM frame order
      // when available so earlier chunks are never masked as ahead.
      const chunkFrame = doc.defaultView?.frameElement ?? null;
      let isAfterActive = seenActiveDoc;
      if (activeFrame && chunkFrame) {
        const pos = activeFrame.compareDocumentPosition(chunkFrame);
        if ((pos & Node.DOCUMENT_POSITION_DISCONNECTED) === 0) {
          isAfterActive = (pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        }
      }
      if (isAfterActive) {
        maskFullDocument(overlayer, doc, maskColor, maskKey);
      } else {
        deleteFullMaskColor(overlayer, maskKey);
        overlayer.remove(maskKey);
      }
      continue;
    }

    // Subsequent sections visible in scrolled mode or multi-page spread are entirely ahead.
    maskFullDocument(overlayer, doc, maskColor, maskKey);
  }
};

export const clearAheadMask = (view: AheadMaskView, key: string = AHEAD_MASK_KEY): void => {
  for (const content of view.renderer.getContents()) {
    const overlayer = content.overlayer as AheadMaskOverlayer | undefined;
    if (overlayer) {
      deleteFullMaskColor(overlayer, key);
      overlayer.remove(key);
    }
  }
};
