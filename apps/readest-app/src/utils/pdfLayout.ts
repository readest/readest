/**
 * Where the text of a PDF page is printed, read from its pdf.js text layer: the
 * lines, the column each is in, and the order they are read in. A page can be
 * turned, or the text on it: the boxes are where they are with the text upright.
 */

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PdfRun {
  el: Element;
  box: Box;
  /** Its place among the runs of the text layer. */
  index: number;
}

/** A line as it is printed: runs level with each other and a word space apart. */
export interface PrintedLine extends Box {
  runs: PdfRun[];
}

export interface PdfPage {
  /** How far the text is turned, clockwise: 0, 90, 180 or 270 degrees. */
  turn: number;
  /** Height of the body text. */
  em: number;
  lines: PrintedLine[];
  /** The runs as they are read. */
  runs: PdfRun[];
  /** The lines as they are read, for a page whose file has them in another order. */
  sortedLines: PrintedLine[] | null;
  getColumn: (line: PrintedLine) => Box;
  /** The column of the body text a line belongs to, also for a piece of a formula. */
  getTextColumn: (line: PrintedLine) => Box | undefined;
}

/** A box of a page whose text is turned by `turn`, with the text turned upright. */
export const toUpright = ({ left, right, top, bottom }: Box, turn: number): Box => {
  if (turn === 90) return { left: top, right: bottom, top: -right, bottom: -left };
  if (turn === 180) return { left: -right, right: -left, top: -bottom, bottom: -top };
  if (turn === 270) return { left: -bottom, right: -top, top: left, bottom: right };
  return { left, right, top, bottom };
};
export const pointToUpright = (x: number, y: number, turn: number) => {
  const { left, top } = toUpright({ left: x, right: x, top: y, bottom: y }, turn);
  return { x: left, y: top };
};

export const overlapX = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left);
export const overlapY = (a: Box, b: Box) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
export const widthOf = (box: Box) => box.right - box.left;
export const heightOf = (box: Box) => box.bottom - box.top;
export const middleY = (box: Box) => (box.top + box.bottom) / 2;
export const distanceX = (box: Box, x: number) => Math.max(box.left - x, 0, x - box.right);
export const distanceY = (box: Box, y: number) => Math.max(box.top - y, 0, y - box.bottom);
export const nearest = <T>(items: T[], distance: (item: T) => number): T | undefined => {
  let best: T | undefined;
  let bestDistance = Infinity;
  for (const item of items) {
    const d = distance(item);
    if (d < bestDistance) [best, bestDistance] = [item, d];
  }
  return best;
};
export const union = <T extends Box>(a: T, b: Box): T => ({
  ...a,
  left: Math.min(a.left, b.left),
  right: Math.max(a.right, b.right),
  top: Math.min(a.top, b.top),
  bottom: Math.max(a.bottom, b.bottom),
});
export const isInColumn = (line: Box, column: Box) =>
  overlapX(line, column) >= Math.min(widthOf(line), widthOf(column)) / 2;

/** Body text is set in lines at least this wide, in em. */
const MIN_TEXT_WIDTH = 10;

const textOf = (run: PdfRun) => run.el.textContent ?? '';

const getRunElements = (layer: Element) =>
  [...layer.querySelectorAll('span:not(.markedContent)')].filter(
    (el) => el.textContent?.trim() && !el.parentElement?.closest('span:not(.markedContent)'),
  );

/** The turn of most of the text, as a page can have a stamp down its side. */
const getTurn = (layer: Element, els: Element[]): number => {
  const pageTurn = Number((layer as HTMLElement).dataset['mainRotation']) || 0;
  const lengths = [0, 0, 0, 0];
  for (const el of els) {
    const turn = parseFloat((el as HTMLElement).style.getPropertyValue('--rotate')) || 0;
    lengths[(Math.round((pageTurn + turn) / 90) + 4) % 4]! += el.textContent!.length;
  }
  return 90 * lengths.indexOf(Math.max(...lengths));
};

const getRuns = (els: Element[], turn: number): PdfRun[] =>
  els
    .map((el) => {
      const { left, right, top, bottom } = toUpright(el.getBoundingClientRect(), turn);
      const height = bottom - top;
      // foliate-js marks a tall bracket, which is drawn below the box of its text
      const ink = (el as HTMLElement).dataset['ink']?.split(' ').map(Number);
      const box = ink
        ? { left, right, top: top + ink[0]! * height, bottom: top + ink[1]! * height }
        : { left, right, top, bottom };
      return { el, box };
    })
    .filter(({ box }) => widthOf(box) && heightOf(box))
    .map((run, index) => ({ ...run, index }));

const getPrintedLines = (runs: PdfRun[]): PrintedLine[] => {
  let lines: PrintedLine[] = [];
  for (const run of [...runs].sort((a, b) => a.box.top - b.box.top)) {
    let line: PrintedLine = { ...run.box, runs: [run] };
    const height = heightOf(run.box);
    const isSameLine = ({ box }: { box: Box }) => {
      const em = Math.min(height, heightOf(box));
      // A bracket around several lines is none of them
      return (
        Math.max(height, heightOf(box)) < 2 * em &&
        overlapY(run.box, box) > em / 2 &&
        overlapX(run.box, box) > -em
      );
    };
    lines = lines.filter((l) => {
      if (l.bottom < run.box.top || !l.runs.some(isSameLine)) return true;
      line = { ...union(line, l), runs: [...l.runs, ...line.runs] };
      return false;
    });
    lines.push(line);
  }
  for (const line of lines) line.runs.sort((a, b) => a.index - b.index);
  return lines;
};

/** The lines of the column `line` is in: it grows by the closest line above or
 * below, for as long as nothing else is beside the lines it holds. */
const growColumn = (line: PrintedLine, lines: PrintedLine[]) => {
  const column = { box: line as Box, lines: [line] };
  let rest = lines.filter((l) => l !== line);
  while (true) {
    const isAlone = (l: PrintedLine) => {
      const grown = union(column.box, l);
      return !rest.some(
        (o) =>
          o !== l && overlapX(o, grown) > 0 && middleY(o) > grown.top && middleY(o) < grown.bottom,
      );
    };
    const next = rest
      .filter((l) => overlapX(l, column.box) > 0)
      .map((l) => ({ l, distance: Math.max(0, -overlapY(l, column.box)) }))
      .sort((a, b) => a.distance - b.distance)
      .find(({ l }) => isAlone(l))?.l;
    if (!next) return column;
    column.box = union(column.box, next);
    column.lines.push(next);
    rest = rest.filter((l) => l !== next);
  }
};

/** Whether other lines come between the runs of this one in the file. */
const isTorn = ({ runs }: PrintedLine) => runs.at(-1)!.index - runs[0]!.index >= runs.length;

const isRtl = ({ runs }: PrintedLine) => runs.some(({ el }) => (el as HTMLElement).dir === 'rtl');

/** Whether text of this line comes later in the file than text after it, or ends
 * the line a word space away. A line can also be torn when it is two, of columns
 * close to each other. */
const isFilledIn = (line: PrintedLine) => {
  const runs = [...line.runs].sort((a, b) => a.box.left - b.box.left);
  const isLate = (run: PdfRun, i: number) => {
    const last = runs[i - 1];
    if (!last || run.index === last.index + 1) return false;
    const em = Math.min(heightOf(run.box), heightOf(last.box));
    return run.index < last.index || run.box.left - last.box.right < em / 2;
  };
  return !isRtl(line) && isTorn(line) && runs.some(isLate);
};

/**
 * The lines in the order they are read. A browser writes a page's formulas to a
 * PDF after its text, so the file's order is kept only for the lines that follow
 * it down their column, as most of the text does. The others go below the line
 * they are printed under.
 */
const sortLines = (
  lines: PrintedLine[],
  getTextColumn: (line: PrintedLine) => Box | undefined,
): PrintedLine[] => {
  const lengthOf = (line: PrintedLine) =>
    line.runs.reduce((sum, run) => sum + textOf(run).length, 0);
  const mainIndex = new Map(
    lines.map((line) => [line, nearest(line.runs, (run) => -textOf(run).length)!.index]),
  );
  const inFile = (a: PrintedLine, b: PrintedLine) => mainIndex.get(a)! - mainIndex.get(b)!;

  const columns: { box?: Box; lines: PrintedLine[] }[] = [];
  for (const line of lines) {
    const box = getTextColumn(line);
    const known = columns.find((column) =>
      box && column.box
        ? overlapX(box, column.box) > 0.7 * Math.max(widthOf(box), widthOf(column.box))
        : box === column.box,
    );
    if (known) known.lines.push(line);
    else columns.push({ box, lines: [line] });
  }

  const sorted: PrintedLine[] = [];
  const moved: [line: PrintedLine, column: PrintedLine[]][] = [];
  for (const column of columns) {
    column.lines.sort((a, b) => middleY(a) - middleY(b) || a.left - b.left);
    // The longest text in file order down the column
    const chains: { line: PrintedLine; length: number; before?: (typeof chains)[number] }[] = [];
    for (const line of column.lines) {
      const before = nearest(
        chains.filter((chain) => inFile(chain.line, line) < 0),
        (chain) => -chain.length,
      );
      chains.push({ line, length: lengthOf(line) + (before?.length ?? 0), before });
    }
    const kept = new Set<PrintedLine>();
    for (let chain = nearest(chains, (c) => -c.length); chain; chain = chain.before)
      kept.add(chain.line);
    for (const line of column.lines) {
      if (kept.has(line)) sorted.push(line);
      else moved.push([line, column.lines]);
    }
  }
  sorted.sort(inFile);
  for (const [line, column] of moved) {
    const above = column[column.indexOf(line) - 1];
    const below = column.slice(column.indexOf(line)).find((l) => sorted.includes(l));
    sorted.splice(above ? sorted.indexOf(above) + 1 : sorted.indexOf(below!), 0, line);
  }
  return sorted;
};

const measure = (layer: Element): PdfPage => {
  const els = getRunElements(layer);
  const turn = getTurn(layer, els);
  const runs = getRuns(els, turn);
  const lines = getPrintedLines(runs);
  const heights = runs.map(({ box }) => heightOf(box)).sort((a, b) => a - b);
  const em = heights[Math.floor(heights.length / 2)] ?? 0;

  const columns = new Map<PrintedLine, Box>();
  const getColumn = (line: PrintedLine) => {
    if (!columns.has(line)) {
      const column = growColumn(line, lines);
      for (const l of column.lines) if (!columns.has(l)) columns.set(l, column.box);
    }
    return columns.get(line)!;
  };
  const isText = (line: PrintedLine) => widthOf(line) >= MIN_TEXT_WIDTH * em;
  const text = lines.filter(isText);
  const textColumns = new Map<PrintedLine, Box | undefined>();
  const getTextColumn = (line: PrintedLine) => {
    if (!textColumns.has(line)) {
      const closest = isText(line)
        ? line
        : nearest(
            text.filter((l) => overlapX(l, line) >= widthOf(line) / 2),
            (l) => -overlapY(l, line),
          );
      textColumns.set(line, closest && getColumn(closest));
    }
    return textColumns.get(line);
  };

  let sortedLines: PrintedLine[] | null = null;
  if (text.some(isFilledIn)) {
    for (const line of lines)
      if (isTorn(line) && !isRtl(line)) line.runs.sort((a, b) => a.box.left - b.box.left);
    sortedLines = sortLines(lines, getTextColumn);
  }
  return {
    turn,
    em,
    lines,
    runs: sortedLines?.flatMap((line) => line.runs) ?? runs,
    sortedLines,
    getColumn,
    getTextColumn,
  };
};

const pages = new WeakMap<Element, { key: unknown[]; page: PdfPage }>();

/** Measures the page once for as long as its text stays where it is. */
export const measurePdfPage = (layer: Element): PdfPage => {
  const { left, top, width, height } = layer.getBoundingClientRect();
  const key = [left, top, width, height, layer.childElementCount, layer.firstElementChild];
  const known = pages.get(layer);
  if (known?.key.every((value, i) => value === key[i])) return known.page;
  const page = measure(layer);
  pages.set(layer, { key, page });
  return page;
};

/** A part of a run, by the letters it starts and ends at. */
export interface PdfSlice {
  run: PdfRun;
  from: number;
  to: number;
}

export const getSliceRange = ({ run: { el }, from, to }: PdfSlice): Range => {
  const range = el.ownerDocument.createRange();
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let start = 0;
  let isStarted = false;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const end = start + node.length;
    if (!isStarted && from < end) {
      range.setStart(node, from - start);
      isStarted = true;
    }
    if (to <= end) {
      range.setEnd(node, to - start);
      break;
    }
    start = end;
  }
  return range;
};

/** The two ends of `range` as places in the page as it is read. */
const getPlaces = (range: Range, { runs }: PdfPage) => {
  const places = new Map(runs.map((run, i) => [run.el, i]));
  const inFile = [...runs].sort((a, b) => a.index - b.index);

  const locate = (container: Node, offset: number, isStart: boolean) => {
    let el = container.nodeType === Node.ELEMENT_NODE ? container : container.parentNode;
    while (el && !places.has(el as Element)) el = el.parentNode;
    if (el) {
      const before = range.cloneRange();
      before.setStart(el, 0);
      before.setEnd(container, offset);
      return { place: places.get(el as Element)!, at: before.toString().length };
    }
    // Between the runs, as when all is selected: the runs that are inside
    let low = 0;
    let high = inFile.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const side = range.comparePoint(inFile[middle]!.el, 0);
      if (isStart ? side < 0 : side <= 0) low = middle + 1;
      else high = middle;
    }
    const run = inFile[isStart ? low : low - 1];
    if (!run) return null;
    // From before all of the text, or to after it, is also so as it is read
    if (isStart) return { place: low === 0 ? 0 : places.get(run.el)!, at: 0 };
    const place = low === runs.length ? runs.length - 1 : places.get(run.el)!;
    return { place, at: textOf(runs[place]!).length };
  };

  const start = locate(range.startContainer, range.startOffset, true);
  const end = locate(range.endContainer, range.endOffset, false);
  if (!start || !end) return null;
  const isReversed = start.place > end.place || (start.place === end.place && start.at > end.at);
  return { first: isReversed ? end : start, last: isReversed ? start : end, isReversed };
};

/** Whether the end of `range` is read before its start. */
export const isReadReversed = (range: Range, page: PdfPage) =>
  !!page.sortedLines && !!getPlaces(range, page)?.isReversed;

/** The text between the two ends of `range` as the page is read. */
export const getPdfSlices = (range: Range, page: PdfPage): PdfSlice[] => {
  const places = getPlaces(range, page);
  if (!places) return [];
  const { first, last } = places;
  return page.runs
    .slice(first.place, last.place + 1)
    .map((run, i) => ({
      run,
      from: i === 0 ? first.at : 0,
      to: first.place + i === last.place ? last.at : textOf(run).length,
    }))
    .filter(({ from, to }) => from < to);
};
