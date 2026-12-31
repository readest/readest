/**
 * Warichu (割注/夹注) — Runtime Layout
 *
 * Each chunk is placed directly in the parent container (not nested in
 * a wrapper). All nodes belonging to the same warichu share a unique
 * data-warichu-id. The first node (.warichu-head) also carries the
 * full text and paren data for relayout.
 */

let warichuIdCounter = 0;

// What the notes of a document were laid out for: see getLineKey.
const lineKeys = new WeakMap<Document, string>();

export function layoutWarichu(doc: Document): void {
  const pending = Array.from(doc.querySelectorAll<HTMLElement>('.warichu-pending'));
  if (!pending.length) return;

  const line = getLine(doc);
  if (!line) return;
  lineKeys.set(doc, line.key);
  const fullLineChars = measureFullLine(doc, line);

  // Each measurement after a change lays the whole chapter out again, over 10 ms in WebKit.
  // Only the notes before it in its block move a note along its line, so take the first note
  // of every block at once, then the second ones.
  const blocks = new Map<Element, HTMLElement[]>();
  for (const note of pending) {
    const block = getBlock(note);
    const notes = blocks.get(block);
    if (notes) notes.push(note);
    else blocks.set(block, [note]);
  }
  for (let i = 0; ; i++) {
    const notes = [...blocks.values()].flatMap((inBlock) => inBlock[i] ?? []);
    if (!notes.length) break;

    const probes = notes.map((note) => {
      const open = createParen(doc, 'open', note.dataset['open'] || '');
      const chunks = createProbes(doc, fullLineChars);
      note.before(open, ...chunks);
      return { open, chunks };
    });
    const firstLineChars = probes.map(({ chunks }) => countFirstLine(chunks, line.isVertical));
    for (const { open, chunks } of probes) for (const el of [open, ...chunks]) el.remove();

    notes.forEach((note, k) => {
      const { text, html, openParen, closeParen } = getData(note);
      if (!text) return;
      const wid = 'w' + warichuIdCounter++;
      note.replaceWith(
        ...buildNodes(
          doc,
          wid,
          text,
          html,
          openParen,
          closeParen,
          firstLineChars[k]!,
          fullLineChars,
        ),
      );
    });
  }
}

/**
 * Lay the notes out again for lines of another length or font size: put each back as it was
 * before its first layout, and start over.
 */
export function relayoutWarichu(doc: Document): void {
  const heads = Array.from(doc.querySelectorAll<HTMLElement>('.warichu-head'));
  if (!heads.length) return;

  const line = getLine(doc);
  if (!line || line.key === lineKeys.get(doc)) return;

  for (const head of heads) {
    const { text, html, openParen, closeParen } = getData(head);
    const note = doc.createElement('span');
    note.className = 'warichu-pending';
    Object.assign(note.dataset, { text, html, open: openParen, close: closeParen });
    const nodes = doc.querySelectorAll(`[data-warichu-id="${head.dataset['warichuId']}"]`);
    nodes[0]!.before(note);
    for (const node of nodes) node.remove();
  }
  layoutWarichu(doc);
}

// ── Core measurement ──────────────────────────────────────────────────

/** Pieces of a note to measure with, enough to run over the end of a line of `lineChars`. */
function createProbes(doc: Document, lineChars: number): HTMLElement[] {
  return Array.from({ length: Math.ceil(lineChars / CHARS_PER_CHUNK) + 2 }, () => {
    const chunk = doc.createElement('span');
    chunk.className = 'warichu-chunk';
    chunk.style.visibility = 'hidden';
    const createLine = () => {
      const line = doc.createElement('span');
      line.className = 'warichu-line';
      line.textContent = '国'.repeat(CHARS_PER_CHUNK);
      return line;
    };
    chunk.append(createLine(), doc.createElement('br'), createLine());
    return chunk;
  });
}

/** The characters in each small line of the probes, up to where they go on in the next line. */
function countFirstLine(chunks: HTMLElement[], isVertical: boolean): number {
  // Lines of vertical text are side by side, so the next one is to the side
  const places = chunks.map((chunk) => chunk.getBoundingClientRect()[isVertical ? 'left' : 'top']);
  const next = places.findIndex((place) => Math.abs(place - places[0]!) > 2);
  return Math.max(2, (next < 0 ? places.length : next) * CHARS_PER_CHUNK);
}

function measureFullLine(doc: Document, { isVertical, size }: Line): number {
  const block = doc.createElement('div');
  block.style.visibility = 'hidden';
  const char = doc.createElement('span');
  char.style.cssText =
    'font-size: 0.5em; line-height: 1.1; position: absolute; white-space: nowrap';
  char.textContent = '国';
  block.append(char);
  doc.body.append(block);
  const { width, height } = char.getBoundingClientRect();
  const chunks = createProbes(doc, size / (isVertical ? height : width));
  char.replaceWith(...chunks);
  const chars = countFirstLine(chunks, isVertical);
  block.remove();
  return chars;
}

/** The block whose lines the note is in. */
function getBlock(note: HTMLElement): Element {
  let block = note.parentElement!;
  while (getComputedStyle(block).display.startsWith('inline')) block = block.parentElement!;
  return block;
}

// ── Build nodes ───────────────────────────────────────────────────────

// Maximum characters per line in a single physical chunk. Keeping this
// small ensures each inline-block chunk has a tiny inline-axis size,
// allowing CSS column boundaries to break between adjacent chunks
// instead of pushing an oversized block to the next column.
const CHARS_PER_CHUNK = 2;

// Characters that must not appear at the start of a line (kinsoku).
const KINSOKU_NO_START = new Set([
  '，',
  '。',
  '、',
  '）',
  '）',
  '」',
  '』',
  '】',
  '〕',
  '］',
  '！',
  '？',
  '：',
  '；',
  '．',
  '‥',
  '…',
  '・',
]);

function buildNodes(
  doc: Document,
  wid: string,
  text: string,
  html: string,
  openParen: string,
  closeParen: string,
  firstChunkChars: number,
  fullLineChars: number,
): Node[] {
  const nodes: Node[] = [];
  const totalChars = text.length;
  const useHtml = html.length > 0;

  // Open paren
  if (openParen) {
    const op = createParen(doc, 'open', openParen);
    op.dataset['warichuId'] = wid;
    nodes.push(op);
  }

  // ── Phase 1: generate (t1, t2) pairs grouped by segment (= column) ──
  // Track both plain text positions and corresponding HTML slices.
  const allPairs: { t1: string; t2: string; h1: string; h2: string }[] = [];
  const segBounds: { start: number; end: number }[] = [];

  let off = 0;
  let isFirstSeg = true;
  while (off < totalChars) {
    const maxPerLine = isFirstSeg ? firstChunkChars : fullLineChars;
    isFirstSeg = false;
    const remaining = totalChars - off;
    const segLen = remaining <= maxPerLine * 2 ? remaining : maxPerLine * 2;
    const segText = text.slice(off, off + segLen);

    const mid = Math.ceil(segText.length / 2);
    const topLine = segText.slice(0, mid);
    const botLine = segText.slice(mid);

    // Get corresponding HTML slices
    const topHtml = useHtml ? sliceHtml(html, off, off + mid) : '';
    const botHtml = useHtml ? sliceHtml(html, off + mid, off + segLen) : '';

    off += segLen;

    const segStart = allPairs.length;
    const pairCount = Math.max(topLine.length, botLine.length);
    for (let ci = 0; ci < pairCount; ci += CHARS_PER_CHUNK) {
      const t1 = topLine.slice(ci, ci + CHARS_PER_CHUNK);
      const t2 = botLine.slice(ci, ci + CHARS_PER_CHUNK);
      const h1 = useHtml ? sliceHtmlRelative(topHtml, topLine, ci, ci + CHARS_PER_CHUNK) : '';
      const h2 = useHtml ? sliceHtmlRelative(botHtml, botLine, ci, ci + CHARS_PER_CHUNK) : '';
      if (t1 || t2) {
        allPairs.push({ t1, t2, h1, h2 });
      }
    }
    segBounds.push({ start: segStart, end: allPairs.length - 1 });
  }

  // ── Phase 2: kinsoku at column (segment) boundaries ──
  for (let si = 0; si < segBounds.length; si++) {
    const { start, end } = segBounds[si]!;
    const first = allPairs[start];
    if (!first) continue;

    if (first.t1.length > 0 && KINSOKU_NO_START.has(first.t1[0]!) && si > 0) {
      const prevEnd = segBounds[si - 1]!.end;
      const ch = first.t1[0]!;
      allPairs[prevEnd]!.t2 += ch;
      allPairs[prevEnd]!.h2 += ch;
      first.t1 = first.t1.slice(1);
      first.h1 = removeFirstVisibleChar(first.h1);
    }

    if (first.t2.length > 0 && KINSOKU_NO_START.has(first.t2[0]!)) {
      if (start === end && first.t1.length > 1) {
        // Single-chunk segment: moving the kinsoku char to the end of t1
        // would leave t2 empty (e.g. "長東"/"。" → "長東。"/"").
        // Instead pull the last char of t1 down so the kinsoku char is
        // no longer at the start of t2.  e.g. "長東"/"。" → "長"/"東。".
        const lastChar = first.t1[first.t1.length - 1]!;
        first.t1 = first.t1.slice(0, -1);
        first.t2 = lastChar + first.t2;
        if (first.h1) {
          first.h1 = removeLastVisibleChar(first.h1);
        }
        first.h2 = lastChar + first.h2;
      } else {
        // Multi-chunk segment or t1 has only 1 char: push the kinsoku
        // char to the end of the last chunk's top line.
        const ch = first.t2[0]!;
        allPairs[end]!.t1 += ch;
        allPairs[end]!.h1 += ch;
        first.t2 = first.t2.slice(1);
        first.h2 = removeFirstVisibleChar(first.h2);
      }
    }
  }

  // ── Phase 3: create DOM nodes ──
  let isFirstHead = true;
  for (const { t1, t2, h1, h2 } of allPairs) {
    if (!t1 && !t2) continue;

    const chunk = doc.createElement('span');
    chunk.className = 'warichu-chunk';
    chunk.dataset['warichuId'] = wid;

    if (isFirstHead) {
      chunk.classList.add('warichu-head');
      chunk.dataset['text'] = text;
      chunk.dataset['html'] = html;
      chunk.dataset['open'] = openParen;
      chunk.dataset['close'] = closeParen;
      isFirstHead = false;
    }

    const l1 = doc.createElement('span');
    l1.className = 'warichu-line';
    if (useHtml && h1) {
      l1.innerHTML = h1;
    } else {
      l1.textContent = t1 || '\u200B';
    }
    chunk.appendChild(l1);

    chunk.appendChild(doc.createElement('br'));
    const l2 = doc.createElement('span');
    l2.className = 'warichu-line';
    if (useHtml && h2) {
      l2.innerHTML = h2;
    } else {
      l2.textContent = t2 || '\u200B';
    }
    chunk.appendChild(l2);

    nodes.push(chunk);
  }

  // Close paren
  if (closeParen) {
    const cp = createParen(doc, 'close', closeParen);
    cp.dataset['warichuId'] = wid;
    nodes.push(cp);
  }

  return nodes;
}

// ── Helpers ───────────────────────────────────────────────────────────

interface Line {
  isVertical: boolean;
  size: number;
  /** Changes with what a line of a note holds. */
  key: string;
}

function createParen(doc: Document, side: 'open' | 'close', text: string): HTMLElement {
  const paren = doc.createElement('span');
  paren.className = `warichu-${side}`;
  paren.textContent = text;
  return paren;
}

function getData(el: HTMLElement) {
  return {
    text: el.dataset['text'] || '',
    html: el.dataset['html'] || '',
    openParen: el.dataset['open'] || '',
    closeParen: el.dataset['close'] || '',
  };
}

/** The length of the book's lines, read without laying anything out. */
function getLine(doc: Document): Line | null {
  const win = doc.defaultView;
  if (!win) return null;
  const { writingMode, fontSize } = win.getComputedStyle(doc.body);
  const isVertical = writingMode.includes('vertical');
  // Not the root's column width: in a vertical spread WebKit's columns are as wide as the page
  const size = parseFloat(
    win
      .getComputedStyle(doc.documentElement)
      .getPropertyValue(isVertical ? '--available-height' : '--available-width'),
  );
  return size > 0 ? { isVertical, size, key: `${size} ${fontSize}` } : null;
}

// ── HTML slicing helpers ──────────────────────────────────────────────

/**
 * Slice an HTML string by visible character positions [start, end).
 * Tags are preserved and properly opened/closed. Tags that were already open
 * before `start` are re-emitted at the beginning of the slice so the result
 * stays well-formed. HTML entities (e.g. `&amp;`) are treated as one visible
 * character.
 */
export function sliceHtml(html: string, start: number, end: number): string {
  let visibleIdx = 0;
  let i = 0;
  let result = '';
  const openTags: string[] = [];
  let entered = false;

  const enterSlice = () => {
    if (entered) return;
    entered = true;
    for (const t of openTags) result += `<${t}>`;
  };

  while (i < html.length && visibleIdx < end) {
    if (html[i] === '<') {
      const tagEnd = html.indexOf('>', i);
      if (tagEnd === -1) break;
      const tag = html.slice(i, tagEnd + 1);
      const isClosing = tag.startsWith('</');
      const isSelfClosing = tag.endsWith('/>');
      if (visibleIdx >= start) {
        enterSlice();
        result += tag;
      }
      if (!isClosing && !isSelfClosing) {
        const tagName = tag.match(/^<(\w+)/)?.[1] || '';
        if (tagName) openTags.push(tagName);
      } else if (isClosing) {
        const tagName = tag.match(/^<\/(\w+)/)?.[1] || '';
        const lastOpen = openTags.lastIndexOf(tagName);
        if (lastOpen !== -1) openTags.splice(lastOpen, 1);
      }
      i = tagEnd + 1;
    } else {
      const charLen = entityLengthAt(html, i);
      if (visibleIdx >= start && visibleIdx < end) {
        enterSlice();
        result += html.slice(i, i + charLen);
      }
      visibleIdx++;
      i += charLen;
    }
  }

  // Close any unclosed tags
  for (let t = openTags.length - 1; t >= 0; t--) {
    result += `</${openTags[t]}>`;
  }

  return result;
}

/**
 * Length of the visible character starting at `i` — 1 for normal chars,
 * or the entity length (e.g. 5 for `&amp;`) when an entity starts here.
 */
function entityLengthAt(html: string, i: number): number {
  if (html[i] !== '&') return 1;
  const semi = html.indexOf(';', i + 1);
  if (semi === -1 || semi - i >= 10) return 1;
  // Validate entity body to avoid swallowing arbitrary `&...;` text
  const body = html.slice(i + 1, semi);
  return /^#?[a-zA-Z0-9]+$/.test(body) ? semi - i + 1 : 1;
}

/**
 * Slice a sub-HTML string relative to a plain text line.
 * `lineHtml` is the HTML for the full line, `lineText` is the plain text.
 * Returns the HTML corresponding to lineText[start:end].
 */
function sliceHtmlRelative(lineHtml: string, lineText: string, start: number, end: number): string {
  if (!lineHtml) return lineText.slice(start, end);
  // Map from the line's text positions to the full HTML
  const actualEnd = Math.min(end, lineText.length);
  return sliceHtml(lineHtml, start, actualEnd);
}

/**
 * Remove the first visible (non-tag) character from an HTML string.
 * HTML entities (e.g. `&amp;`) are treated as one visible character and
 * removed in their entirety.
 */
export function removeFirstVisibleChar(html: string): string {
  let i = 0;
  while (i < html.length) {
    if (html[i] === '<') {
      const end = html.indexOf('>', i);
      if (end === -1) break;
      i = end + 1;
    } else {
      // Found first visible char — remove it (full entity if applicable)
      const charLen = entityLengthAt(html, i);
      return html.slice(0, i) + html.slice(i + charLen);
    }
  }
  return html;
}

/**
 * Remove the last visible (non-tag) character from an HTML string.
 * HTML entities (e.g. `&amp;`) are treated as one visible character and
 * removed in their entirety.
 */
export function removeLastVisibleChar(html: string): string {
  let i = html.length - 1;
  while (i >= 0) {
    if (html[i] === '>') {
      const start = html.lastIndexOf('<', i);
      if (start === -1) break;
      i = start - 1;
    } else if (html[i] === ';') {
      // Possible entity end — look back for `&` and validate the body.
      const amp = html.lastIndexOf('&', i);
      if (amp !== -1 && i - amp < 10) {
        const body = html.slice(amp + 1, i);
        if (/^#?[a-zA-Z0-9]+$/.test(body)) {
          return html.slice(0, amp) + html.slice(i + 1);
        }
      }
      return html.slice(0, i) + html.slice(i + 1);
    } else {
      // Found last visible char — remove it
      return html.slice(0, i) + html.slice(i + 1);
    }
  }
  return html;
}
