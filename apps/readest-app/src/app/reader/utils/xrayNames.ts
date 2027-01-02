import { namePattern, startsWord } from '@/services/xray/names';

// Names the X-Ray knows, underlined in a section (#8015). A custom highlight
// draws them without touching the book's DOM, so CFIs, annotations and Read
// Aloud see the page as before. WebKit before 17.2 has none: no underlines.
const HIGHLIGHT = 'xray-names';
const STYLE_ID = 'readest-xray-names';

/** Whether the system can draw the underlines at all. */
export const canMarkXRayNames = () => !!window.CSS?.highlights;

const marked = new WeakMap<Document, Range[]>();

// WebKit places a highlight's underline by the text's own style and ignores
// the highlight's offset, which left the dots on the bottom stroke of Chinese
// names. There the section's text takes the offset while names are marked,
// which lowers the book's own underlines as much; Chromium needs no help. 20%
// is 0.2em of each element's own font: an em would be the root's, inherited.
const offsetsByText = (win: Window) =>
  /AppleWebKit\//.test(win.navigator.userAgent) &&
  !/Chrome\/|Chromium\//.test(win.navigator.userAgent);

/** Underlines `names` in a section's text; none clears them. */
export const markXRayNames = (doc: Document, names: readonly string[]) => {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const highlights = win?.CSS?.highlights;
  if (!win || !highlights) return;
  const ranges: Range[] = [];
  const pattern = namePattern(names);
  if (doc.body && pattern.source !== '(?:)') {
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // A link stays a link, and a Word Lens hint is not the book's text.
      if (node.parentElement?.closest('a, rt')) continue;
      const text = node.nodeValue ?? '';
      for (const match of text.matchAll(pattern)) {
        if (!startsWord(text, match)) continue;
        const range = doc.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        ranges.push(range);
      }
    }
  }
  marked.set(doc, ranges);
  if (!ranges.length) {
    highlights.delete(HIGHLIGHT);
    doc.getElementById(STYLE_ID)?.remove();
    return;
  }
  highlights.set(HIGHLIGHT, new win.Highlight(...ranges));
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent =
      `::highlight(${HIGHLIGHT}) { text-decoration: underline dotted; text-underline-offset: 0.2em; }` +
      (offsetsByText(win) ? ' :root { text-underline-offset: 20%; }' : '');
    doc.head.append(style);
  }
};

/** The underlined name at a point in the section's viewport. */
export const xrayNameAt = (doc: Document, x: number, y: number): Range | null =>
  marked
    .get(doc)
    ?.find((range) =>
      [...range.getClientRects()].some(
        (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
      ),
    ) ?? null;
