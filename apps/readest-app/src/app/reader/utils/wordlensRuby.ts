import type { GlossOccurrence } from '@/services/wordlens/types';

const GLOSS_CLASS = 'wl-gloss';

interface Segment {
  node: Text;
  /** Offset of this node's text within the concatenated model string. */
  start: number;
}

export interface SectionTextModel {
  text: string;
  locate(offset: number): { node: Text; offset: number };
  /** Whether [start, end) lies in one text node, the only span applyGlosses wraps. */
  canRender(start: number, end: number): boolean;
}

const isEligible = (node: Text): boolean => {
  let p: Node | null = node.parentNode;
  while (p) {
    if (p.nodeType === Node.ELEMENT_NODE) {
      const tag = (p as Element).tagName.toLowerCase();
      if (tag === 'rt' || tag === 'rp' || tag === 'ruby' || tag === 'script' || tag === 'style') {
        return false;
      }
    }
    p = p.parentNode;
  }
  return true;
};

/** Concatenate eligible text nodes and remember each node's slice offset. */
export const buildSectionTextModel = (doc: Document): SectionTextModel => {
  const root = doc.body ?? doc.documentElement;
  const segments: Segment[] = [];
  let text = '';
  if (root) {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        isEligible(n as Text) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text;
      const data = t.data;
      if (!data) continue;
      segments.push({ node: t, start: text.length });
      text += data;
    }
  }
  const locate = (offset: number) => {
    let lo = 0;
    let hi = segments.length - 1;
    let seg = segments[0]!;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = segments[mid]!;
      if (offset < s.start) hi = mid - 1;
      else {
        seg = s;
        lo = mid + 1;
      }
    }
    return { node: seg.node, offset: offset - seg.start };
  };
  // Locate the last character, not the exclusive end: a word ending where its
  // text node ends (`<i>word</i>`, `word<sup>`) would resolve into the next node.
  const canRender = (start: number, end: number) => locate(start).node === locate(end - 1).node;
  return { text, locate, canRender };
};

const selectOccurrence = (range: Range, model: SectionTextModel, occ: GlossOccurrence): boolean => {
  if (!model.canRender(occ.start, occ.end)) return false;
  const s = model.locate(occ.start);
  const e = model.locate(occ.end - 1);
  range.setStart(s.node, s.offset);
  range.setEnd(e.node, e.offset + 1);
  return true;
};

/** Wrap each occurrence as <ruby class=wl-gloss cfi-skip>word<rt cfi-inert>gloss</rt></ruby>. */
export const applyGlosses = (
  doc: Document,
  model: SectionTextModel,
  occurrences: GlossOccurrence[],
): void => {
  const sorted = [...occurrences].sort((a, b) => b.start - a.start);
  // One Range for every hint: the browser updates each live Range on every
  // change to the document until it is collected, so a Range per hint made
  // drawing quadratic in the number of hints.
  const range = doc.createRange();
  for (const occ of sorted) {
    if (!selectOccurrence(range, model, occ)) continue;
    const ruby = doc.createElement('ruby');
    ruby.className = GLOSS_CLASS;
    ruby.setAttribute('cfi-skip', '');
    const rt = doc.createElement('rt');
    rt.setAttribute('cfi-inert', '');
    rt.textContent = occ.gloss;
    try {
      const word = range.extractContents();
      ruby.appendChild(word);
      ruby.appendChild(rt);
      range.insertNode(ruby);
    } catch {
      // Range became invalid (concurrent mutation); skip this one.
    }
  }
};

/** Whether the section shows any hints. */
export const hasGlosses = (doc: Document) => !!doc.querySelector(`ruby.${GLOSS_CLASS}`);
export const countGlosses = (doc: Document) => doc.querySelectorAll(`ruby.${GLOSS_CLASS}`).length;

/**
 * Unwrap every injected gloss and join the text nodes, restoring the original
 * text. A section without glosses is left as it is unless `joinText` asks for
 * the join: this runs for every loaded section after each section load, Word
 * Lens on or off. Returns whether any gloss was removed.
 */
export const clearGlosses = (doc: Document, joinText = false): boolean => {
  const rubies = doc.querySelectorAll(`ruby.${GLOSS_CLASS}`);
  if (!rubies.length && !joinText) return false;
  rubies.forEach((ruby) => {
    ruby.querySelectorAll('rt').forEach((rt) => rt.remove());
    const parent = ruby.parentNode;
    if (!parent) return;
    while (ruby.firstChild) parent.insertBefore(ruby.firstChild, ruby);
    parent.removeChild(ruby);
  });
  (doc.body ?? doc.documentElement)?.normalize();
  return rubies.length > 0;
};

/** The range over a gloss's word, without its <rt> hint; null if it can't be made. */
export const glossWordRange = (ruby: Element): Range | null => {
  const range = ruby.ownerDocument.createRange();
  try {
    range.selectNodeContents(ruby);
    const rt = ruby.querySelector('rt');
    if (rt) range.setEndBefore(rt);
  } catch {
    return null;
  }
  return range;
};

/** Given a tap target, return the base word if it is inside a gloss, else null. */
export const findGlossWord = (target: HTMLElement | null): string | null => {
  const ruby = target?.closest(`ruby.${GLOSS_CLASS}`);
  if (!ruby) return null;
  const clone = ruby.cloneNode(true) as Element;
  clone.querySelectorAll('rt').forEach((rt) => rt.remove());
  const word = clone.textContent?.trim() ?? '';
  return word || null;
};
