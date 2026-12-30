import { getClip } from 'foliate-js/overlayer.js';
import { type PDFPageColors, readPDFPageColors } from './pdfPageColor';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const AHEAD_MASK_KEY = 'ahead-mask';
// The unread rest of the sentence being spoken, redrawn per word while the
// rest of the section keeps its mask until the next sentence.
const AHEAD_MASK_HEAD_KEY = 'ahead-mask-head';
const MEDIA_SEL = 'img, svg, canvas, video, math, iframe';
const LEAF_SEL = 'path, rect, circle, ellipse, line, polyline, polygon, use, image, mspace';
const RUBY_SKIP_SEL = 'rt, rp, rtc';
const RUBY_INERT_SEL = `rt, rtc, [cfi-inert], ${MEDIA_SEL}`;
const NON_TEXT_SEL = `${MEDIA_SEL}, object, embed, hr, input, textarea, select, button`;
const SPLIT_SKIP_SEL = 'rt, rp, rtc, video, canvas, [cfi-inert]';
const NON_OPAQUE_RE =
  /^(?:transparent|none|initial|inherit|unset|revert|currentcolor)$|\b(?:var|env|calc|color-mix|light-dark)\(/i;

export type AheadMaskPageBounds = { left: number; top: number; right: number; bottom: number };
export type AheadMaskRect = AheadMaskPageBounds & {
  width: number;
  height: number;
  page?: AheadMaskPageBounds | null;
  // Degrees clockwise, of the text on a turned PDF page.
  turn?: number;
};
// An element with an opacity of its own, which fades all that is in it as one.
type Fade = { opacity: string; parent?: Fade };
type ColoredBox = AheadMaskPageBounds & { color: string; order: number; fade?: Fade };
type BoxesNear = (cover: AheadMaskPageBounds) => ColoredBox[];
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
type Side = (typeof SIDES)[number];
export type AheadMaskDrawOptions = {
  color?: string;
  // The color behind a rect, where the page is not one color.
  colorAt?: PDFPageColors['colorAt'];
  // Finds the colored boxes of the page near a cover.
  getBoxes?: () => BoxesNear;
  // The sides where the next line (block) and the next glyph (inline) follow.
  grow?: { block: Side; inline: Side };
  // Another cover starts where the range ends.
  meetsNext?: boolean;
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
  // The sentence being spoken, when the active range is a word inside it.
  sentenceRange?: Range | null;
};
const makeRect = ({ left, top, right, bottom }: AheadMaskPageBounds, fill?: string | null) => {
  const el = document.createElementNS(SVG_NS, 'rect');
  el.setAttribute('x', `${left}`);
  el.setAttribute('y', `${top}`);
  el.setAttribute('width', `${right - left}`);
  el.setAttribute('height', `${bottom - top}`);
  if (fill) el.setAttribute('fill', fill);
  return el;
};
const intersect = (a: AheadMaskPageBounds, b: AheadMaskPageBounds): AheadMaskPageBounds => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});
export const drawAheadMask = (
  rects: AheadMaskRect[],
  opts: AheadMaskDrawOptions = {},
): SVGElement => {
  const { color = '#ffffff', colorAt, getBoxes, opacity = 1 } = opts;
  const { extraRects, getExtraRects, skipRangeRects, grow, meetsNext } = opts;
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('fill', color);
  g.setAttribute('fill-opacity', String(opacity));
  // Soft edges would let a cover show around the box painted over it.
  if (getBoxes) g.setAttribute('shape-rendering', 'crispEdges');
  // Custom Reader UI CSS can dim the unread text instead of hiding it:
  // `:root { --overlayer-ahead-mask-opacity: 0.6 }` (#9994).
  g.style.opacity = 'var(--overlayer-ahead-mask-opacity, 1)';
  g.style.pointerEvents = 'none';
  const extra = getExtraRects ? getExtraRects() : extraRects;
  const all = skipRangeRects ? (extra ?? []) : extra?.length ? [...rects, ...extra] : rects;
  const end = meetsNext ? rects[rects.length - 1] : null;
  const vertical = grow?.block === 'left' || grow?.block === 'right';
  const boxesNear = getBoxes?.();
  const parts = new Map<ColoredBox, string>();
  for (const r of all) {
    // Glyph ink reaches past a text rect: descenders below it, an automatic
    // hyphen after it, antialiased edges around it. Grow the rect toward the
    // unread text that follows, and by a pixel elsewhere.
    const { turn = 0 } = r;
    const line = vertical !== (turn % 180 === 90) ? r.width : r.height;
    const pad = { top: 1, right: 1, bottom: 1, left: 1 };
    if (grow) {
      const turned = (side: Side) => SIDES[(SIDES.indexOf(side) + turn / 90) % 4]!;
      pad[turned(grow.block)] = Math.min(line * 0.3, 8);
      // Short of the next letter where covers meet, or it is dimmed twice.
      pad[turned(grow.inline)] = r === end ? line * 0.15 : Math.min(line * 0.5, 12);
    }
    const p = r.page;
    const x = Math.floor(p ? Math.max(r.left - pad.left, p.left) : r.left - pad.left);
    const y = Math.floor(p ? Math.max(r.top - pad.top, p.top) : r.top - pad.top);
    const w = Math.ceil(p ? Math.min(r.right + pad.right, p.right) : r.right + pad.right) - x;
    const h = Math.ceil(p ? Math.min(r.bottom + pad.bottom, p.bottom) : r.bottom + pad.bottom) - y;
    if (w <= 0 || h <= 0) continue;
    const cover = { left: x, top: y, right: x + w, bottom: y + h };
    g.append(makeRect(cover, colorAt?.(cover)));
    // Only the part of a box under the cover, so its read lines stay visible.
    for (const box of boxesNear?.(cover) ?? []) {
      const { left, top, right, bottom } = intersect(cover, box);
      if (left >= right || top >= bottom) continue;
      const part = `M${left} ${top}H${right}V${bottom}H${left}z`;
      parts.set(box, (parts.get(box) ?? '') + part);
    }
  }
  // One path a box, as a path paints its color once where covers overlap. Boxes
  // of one solid color share it, as a long table has thousands.
  const paths: { color: string; fade?: Fade; d: string }[] = [];
  for (const [{ color, fade }, d] of [...parts].sort(([a], [b]) => a.order - b.order)) {
    const last = paths[paths.length - 1];
    if (last?.color === color && last.fade === fade && isOpaqueColor(color)) last.d += d;
    else paths.push({ color, fade, d });
  }
  const groups = new Map<Fade | undefined, Element>([[undefined, g]]);
  const groupOf = (fade?: Fade): Element => {
    let group = groups.get(fade);
    if (!group) {
      group = document.createElementNS(SVG_NS, 'g');
      group.setAttribute('opacity', fade!.opacity);
      groupOf(fade!.parent).append(group);
      groups.set(fade, group);
    }
    return group;
  };
  for (const { color, fade, d } of paths) {
    const el = document.createElementNS(SVG_NS, 'path');
    el.setAttribute('fill', color);
    el.setAttribute('d', d);
    groupOf(fade).append(el);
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
// The paginator paints a section's page color behind its iframe and clears it
// on the body, so it is kept here as the section loads, before that.
const loadedBgs = new WeakMap<Document, string>();
export const keepPageBg = (doc: Document) => {
  const bg = doc.body && doc.defaultView?.getComputedStyle(doc.body).backgroundColor;
  if (bg) loadedBgs.set(doc, bg);
};
// What shows through a page without a background: white where the reader is dark
// and the page is not, as the browser then fills it, else the reader behind it.
const readBgBehind = (frame: Element, isDark: boolean): string | null => {
  const read = (el: Element) => el.ownerDocument.defaultView!.getComputedStyle(el);
  if (!isDark && read(frame).colorScheme === 'dark') return '#ffffff';
  for (let el: Element | null = frame; el; ) {
    const bg = read(el).backgroundColor;
    if (isOpaqueColor(bg)) return bg;
    el = el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null;
  }
  return null;
};
export const readDocBg = (doc?: Document | null, fallbackBg?: string): string => {
  const view = doc?.defaultView;
  if (doc && view) {
    try {
      for (const el of [doc.body, doc.documentElement]) {
        const bg = el ? view.getComputedStyle(el).backgroundColor : '';
        if (isOpaqueColor(bg)) return bg;
      }
      const root = view.getComputedStyle(doc.documentElement);
      const isDark = root.colorScheme === 'dark';
      if (view.frameElement && doc.getElementById('fixed-layout-styles')) {
        const bg = readBgBehind(view.frameElement, isDark);
        if (bg) return bg;
      }
      // As the paginator does: a dark theme or Override Book Color replaces the
      // book's page color, unless there is a background texture.
      const read = (name: string) => root.getPropertyValue(name).trim();
      const textured = !['', 'none'].includes(read('--bg-texture-id'));
      const themed = isDark || read('--override-color') === 'true';
      const loadedBg = loadedBgs.get(doc);
      if (loadedBg && isOpaqueColor(loadedBg) && (textured || !themed)) return loadedBg;
      if (isOpaqueColor(read('--theme-bg-color'))) return read('--theme-bg-color');
    } catch {}
  }
  return fallbackBg && isOpaqueColor(fallbackBg) ? fallbackBg : '#ffffff';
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
// From the end of `from` to the end of `until`, or of the document.
export const buildAheadRange = (doc: Document, from: Range, until?: Range | null): Range | null => {
  const root = doc.body ?? doc.documentElement;
  if (!root?.contains(from.endContainer)) return null;
  try {
    const ahead = doc.createRange();
    ahead.setStart(from.endContainer, from.endOffset);
    if (until) ahead.setEnd(until.endContainer, until.endOffset);
    else ahead.setEnd(root, root.childNodes.length);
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
// Boxes by their place along the page's long side, as a long table has thousands.
const BAND = 256;
const indexBoxes = (boxes: ColoredBox[]): BoxesNear => {
  const bounds = { left: 0, top: 0, right: 0, bottom: 0 };
  for (const box of boxes) {
    bounds.left = Math.min(bounds.left, box.left);
    bounds.top = Math.min(bounds.top, box.top);
    bounds.right = Math.max(bounds.right, box.right);
    bounds.bottom = Math.max(bounds.bottom, box.bottom);
  }
  const isWide = bounds.right - bounds.left > bounds.bottom - bounds.top;
  const bandsOf = (r: AheadMaskPageBounds) => {
    const [start, end] = isWide ? [r.left, r.right] : [r.top, r.bottom];
    return [Math.floor(start / BAND), Math.floor(end / BAND)] as const;
  };
  const bands = new Map<number, ColoredBox[]>();
  for (const box of boxes) {
    const [first, last] = bandsOf(box);
    for (let i = first; i <= last; i++) {
      const band = bands.get(i);
      if (band) band.push(box);
      else bands.set(i, [box]);
    }
  }
  return (cover) => {
    const [first, last] = bandsOf(cover);
    if (first === last) return bands.get(first) ?? [];
    const near = new Set<ColoredBox>();
    for (let i = first; i <= last; i++) for (const box of bands.get(i) ?? []) near.add(box);
    return [...near];
  };
};
// The part of a box inside its border, or inside its padding too.
const insideOf = (r: DOMRect, style: CSSStyleDeclaration, inPadding: boolean) => {
  const edge = (side: 'Left' | 'Top' | 'Right' | 'Bottom') =>
    (Number.parseFloat(style[`border${side}Width`]) || 0) +
    (inPadding ? Number.parseFloat(style[`padding${side}`]) || 0 : 0);
  return {
    left: r.left + edge('Left'),
    top: r.top + edge('Top'),
    right: r.right - edge('Right'),
    bottom: r.bottom - edge('Bottom'),
  };
};
// The elements that the book gives a color of their own, such as a code block, a
// table cell or a panel. Read on each drawing, since the overlayer
// redraws a cover by itself when the section is restyled.
const readColoredBoxes = (doc: Document): BoxesNear => {
  const view = doc.defaultView;
  if (!view || !doc.body) return () => [];
  type Paint = { color: string; layer: string; fade?: Fade };
  const boxes: (ColoredBox & Paint)[] = [];
  const zoom = getWebKitZoom(doc);
  // The colors the cells of a row take from it, the layers that its text flow and
  // its positioned elements start from, what fades it, and the part of the page
  // its content is cut off at, as in a frame a wide table scrolls in.
  type Shown = {
    rows: Paint[];
    flow: string;
    context: string;
    fade?: Fade;
    clip: AheadMaskPageBounds;
  };
  const everywhere = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
  const shown = new Map<Element, Shown>([
    [doc.body, { rows: [], flow: '1', context: '', clip: everywhere }],
  ]);
  const rank = (n: number) => String(n).padStart(10, '0');
  // An image's own color would show where the image is hidden.
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT, (node) =>
    (node as Element).matches(MEDIA_SEL) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  for (let el = walker.nextNode() as Element | null; el; el = walker.nextNode() as Element | null) {
    const behind = shown.get(el.parentElement!)!;
    const style = view.getComputedStyle(el);
    const { backgroundColor: bg, cssFloat, position, display, overflowX, overflowY } = style;
    const { opacity, zIndex, backgroundClip } = style;
    const fade = Number(opacity) < 1 ? { opacity, parent: behind.fade } : behind.fade;
    // As CSS stacks them, by layers that sort as text: a negative z-index (0),
    // the text flow (1), floats (2), then positioned and faded elements (3). One
    // with a z-index or a fade keeps all that is in it together.
    const isPlaced = position !== 'static';
    const hasZ = isPlaced && zIndex !== 'auto';
    const isContext = hasZ || fade !== behind.fade;
    const z = hasZ ? Number(zIndex) : 0;
    let layer = behind.flow;
    if (isPlaced || isContext)
      layer = behind.context + (z < 0 ? `0${rank(z + 2 ** 31)}` : `3${rank(z)}`) + rank(shown.size);
    else if (cssFloat !== 'none') layer += `2${rank(shown.size)}`;
    const isInText = backgroundClip?.endsWith('text');
    const isClear = !bg || isInText || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)';
    const own = isClear ? null : { color: bg, layer, fade };
    const paints = own ? [...behind.rows, own] : behind.rows;
    // A row is painted in its cells, not in the gaps between them.
    const isRow = /^table-(row|header|footer)/.test(display);
    const { clip } = behind;
    const inner = { ...everywhere };
    if (overflowX !== 'visible' || overflowY !== 'visible') {
      const { left, top, right, bottom } = insideOf(el.getBoundingClientRect(), style, false);
      if (overflowX !== 'visible') Object.assign(inner, { left, right });
      if (overflowY !== 'visible') Object.assign(inner, { top, bottom });
    }
    shown.set(el, {
      rows: isRow ? paints : [],
      flow: isContext ? `${layer}1` : layer,
      context: isContext ? layer : behind.context,
      fade,
      clip: intersect(clip, inner),
    });
    if (isRow || !paints.length) continue;
    if (el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue;
    const isCut = /(padding|content)-box$/.test(backgroundClip);
    for (const r of el.getClientRects()) {
      const ownRect = isCut ? insideOf(r, style, backgroundClip.endsWith('content-box')) : r;
      for (const paint of paints) {
        const { left, top, right, bottom } = intersect(clip, paint === own ? ownRect : r);
        if (left >= right || top >= bottom) continue;
        boxes.push({
          left: left * zoom,
          top: top * zoom,
          right: right * zoom,
          bottom: bottom * zoom,
          order: 0,
          ...paint,
        });
      }
    }
  }
  boxes.sort((a, b) => (a.layer < b.layer ? -1 : a.layer > b.layer ? 1 : 0));
  boxes.forEach((box, i) => (box.order = i));
  return indexBoxes(boxes);
};
// What the box a rect scrolls in cuts off (`clip`) is left out of its `page`, not
// of the rect, so a mask with nothing in view is kept until it scrolls into view.
const pushRects = (
  out: AheadMaskRect[],
  raw: Iterable<DOMRect>,
  root: DOMRect | null,
  zoom: number,
  clip: AheadMaskPageBounds | null,
) => {
  const hasRoot = !!root && root.width > 0 && root.height > 0;
  const frame = clip && {
    left: clip.left * zoom,
    top: clip.top * zoom,
    right: clip.right * zoom,
    bottom: clip.bottom * zoom,
  };
  for (const r of raw) {
    if (r.width <= 0 || r.height <= 0) continue;
    const left = r.left * zoom;
    const top = r.top * zoom;
    const right = r.right * zoom;
    const bottom = r.bottom * zoom;
    let page: AheadMaskPageBounds | null = null;
    if (hasRoot && root) {
      const rect = { left, top, right, bottom };
      const shown = frame ? intersect(rect, frame) : rect;
      const x = (shown.left + shown.right) / 2;
      const y = (shown.top + shown.bottom) / 2;
      const pl = root.left + Math.floor((x - root.left) / root.width) * root.width;
      const pt = root.top + Math.floor((y - root.top) / root.height) * root.height;
      page = { left: pl, top: pt, right: pl + root.width, bottom: pt + root.height };
    }
    if (frame) page = page ? intersect(page, frame) : frame;
    out.push({ left, top, right, bottom, width: r.width * zoom, height: r.height * zoom, page });
  }
};

// Mirror foliate Overlayer's splittable walk so inert/media-only ranges skip raw range rects.
const hasOverlayerSplitContent = (doc: Document, range: Range): boolean => {
  const root = toEl(range.commonAncestorContainer) ?? doc.body ?? doc.documentElement;
  if (!root || root.closest(SPLIT_SKIP_SEL)) return false;
  for (const el of root.querySelectorAll('img, svg')) {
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
    const clips = new Map<Element, AheadMaskPageBounds | null>();
    for (const el of matched) {
      if (aheadRange.endContainer === el && aheadRange.endOffset === 0) continue;
      const tag = el.tagName.toLowerCase();
      if (!el.childNodes.length || tag === 'video' || (tag === 'math' && !el.textContent?.trim())) {
        pushRects(out, el.getClientRects(), rootRect, zoom, getClip(el, clips));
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
        pushRects(out, el.getClientRects(), rootRect, zoom, getClip(el, clips));
      } else {
        pushRects(out, sub.getClientRects(), rootRect, zoom, getClip(el, clips));
        if (tag === 'svg' || tag === 'math') {
          for (const leaf of el.querySelectorAll(LEAF_SEL)) {
            if (sub.intersectsNode(leaf) && !(sub.endContainer === leaf && sub.endOffset === 0))
              pushRects(out, leaf.getClientRects(), rootRect, zoom, getClip(leaf, clips));
          }
        }
      }
    }
    return out;
  } catch {
    return [];
  }
};
// Where each overlayer's section mask starts, so a word that leaves it
// unchanged doesn't redraw the rest of the section, and the colored boxes read
// for it, which the covers inside the sentence use too.
type Drawn = { from: (Node | number | string)[]; boxes?: BoxesNear };
const drawnFrom = new WeakMap<AheadMaskOverlayer, Drawn>();
type MaskColor = { color: string; pdf: PDFPageColors | null };
const removeMasks = (ol: AheadMaskOverlayer) => {
  drawnFrom.delete(ol);
  ol.remove(AHEAD_MASK_KEY);
  ol.remove(AHEAD_MASK_HEAD_KEY);
};
const growthOf = (doc: Document): NonNullable<AheadMaskDrawOptions['grow']> => {
  const style = doc.defaultView?.getComputedStyle(doc.body ?? doc.documentElement);
  const mode = style?.writingMode ?? '';
  const rtl = style?.direction === 'rtl';
  if (mode.startsWith('vertical') || mode.startsWith('sideways'))
    return { block: mode.endsWith('lr') ? 'right' : 'left', inline: rtl ? 'top' : 'bottom' };
  return { block: 'bottom', inline: rtl ? 'left' : 'right' };
};
const applyMask = (
  ol: AheadMaskOverlayer,
  doc: Document,
  range: Range,
  { color, pdf }: MaskColor,
  key: string,
  getBoxes: () => BoxesNear,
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
  const grow = growthOf(doc);
  ol.add(key, range, drawAheadMask, {
    color,
    colorAt: pdf?.colorAt,
    getBoxes: pdf ? undefined : getBoxes,
    getExtraRects,
    skipRangeRects,
    grow,
    meetsNext: key === AHEAD_MASK_HEAD_KEY,
  });
  return true;
};
// Mask from the end of `from` to the end of the section.
const maskFrom = (
  ol: AheadMaskOverlayer,
  doc: Document,
  from: Range,
  color: MaskColor,
  activeRange?: Range | null,
) => {
  const { startContainer, startOffset, endContainer, endOffset } = from;
  const key = `${color.color}|${color.pdf?.key}`;
  const drawn: Drawn = { from: [startContainer, startOffset, endContainer, endOffset, key] };
  if (drawnFrom.get(ol)?.from.every((part, i) => part === drawn.from[i])) return;
  drawnFrom.delete(ol);
  const ahead = buildAheadRange(doc, from);
  if (!ahead) return ol.remove(AHEAD_MASK_KEY);
  const getBoxes = () => (drawn.boxes = readColoredBoxes(doc));
  if (applyMask(ol, doc, ahead, color, AHEAD_MASK_KEY, getBoxes, activeRange))
    drawnFrom.set(ol, drawn);
};
const maskFullDoc = (doc: Document, ol: AheadMaskOverlayer, color: MaskColor) => {
  const root = doc.body ?? doc.documentElement;
  if (!root) return removeMasks(ol);
  ol.remove(AHEAD_MASK_HEAD_KEY);
  const start = doc.createRange();
  start.setStart(root, 0);
  maskFrom(ol, doc, start, color);
};
const endsBefore = (range: Range, other: Range): boolean => {
  try {
    return range.compareBoundaryPoints(Range.END_TO_END, other) < 0;
  } catch {
    return false;
  }
};
export const applyAheadMask = (
  view: AheadMaskView,
  activeRange: Range,
  activeSectionIndex: number,
  fallbackBg?: string,
  opts: ApplyAheadMaskOptions = {},
): void => {
  const { sentenceRange } = opts;
  const activeDoc = activeRange.endContainer.ownerDocument;
  const activeFrame = activeDoc?.defaultView?.frameElement ?? null;
  let seenActiveDoc = false;
  for (const { doc, index, overlayer } of view.renderer.getContents()) {
    if (!doc || !overlayer) continue;
    const ol = overlayer as AheadMaskOverlayer;
    const color = { color: readDocBg(doc, fallbackBg), pdf: readPDFPageColors(doc) };
    if (doc === activeDoc) {
      seenActiveDoc = true;
      // A word inside the sentence: the mask after the sentence stays, and
      // only the rest of the sentence is drawn again.
      const sentence =
        sentenceRange && sentenceRange.endContainer.ownerDocument === doc ? sentenceRange : null;
      const inSentence = !!sentence && endsBefore(activeRange, sentence);
      const endsInSentence = !!sentence && !endsBefore(sentence, activeRange);
      maskFrom(ol, doc, endsInSentence ? sentence : activeRange, color, activeRange);
      const head = inSentence ? buildAheadRange(doc, activeRange, sentence) : null;
      const getBoxes = () => drawnFrom.get(ol)?.boxes ?? readColoredBoxes(doc);
      if (!head || !applyMask(ol, doc, head, color, AHEAD_MASK_HEAD_KEY, getBoxes, activeRange))
        ol.remove(AHEAD_MASK_HEAD_KEY);
    } else if (typeof index === 'number' && index > activeSectionIndex) {
      maskFullDoc(doc, ol, color);
    } else if (index === activeSectionIndex) {
      const f = doc.defaultView?.frameElement ?? null;
      const pos = activeFrame && f ? activeFrame.compareDocumentPosition(f) : 1;
      const isAhead = pos & 1 ? seenActiveDoc : Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING);
      if (isAhead) maskFullDoc(doc, ol, color);
      else removeMasks(ol);
    } else {
      removeMasks(ol);
    }
  }
};
// From every section shown, or only from those before `beforeIndex`.
export const clearAheadMask = (view: AheadMaskView, beforeIndex = Infinity): void => {
  for (const { index = 0, overlayer } of view.renderer.getContents()) {
    if (overlayer && index < beforeIndex) removeMasks(overlayer as AheadMaskOverlayer);
  }
};
