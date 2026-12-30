import type { Panel } from '../app/reader/utils/comicPanels';

/** A line along the page: `at` its start, moving by `slope` with every pixel. */
type Line = { at: number; slope: number };
type Region = [top: Line, bottom: Line, left: Line, right: Line];

const INK = 0;
const FAINT = 1;
const PAPER = 2;

// All as a share of the page's height or width.
const MAX_GUTTER = 0.03;
const MIN_HEIGHT = 0.085;
const MIN_WIDTH = 0.1;
const RIM = 0.012;
// How far a gutter may slant over its length.
const MAX_SLANT = 0.2;
const MIN_GAIN = 0.01;
// The share of a gutter that has one width between two drawings. Lettering and
// balloons cross the rest. One with a drawing at an end needs more of it.
const OPEN_GUTTER = 0.55;
const CLOSED_GUTTER = 0.72;
// Lines nearly as good as a gutter leave the page in doubt.
const OPEN_DOUBT = 0.42;
const CLOSED_DOUBT = 0.68;
const OPEN_INK = 0.2;
const MAX_INK = 0.28;
// With wide margins the panels cover less than half of the page. So do a title and a
// drawing, but those are only two, and a text, but its gaps score lower than gutters.
const MIN_COVER = 0.3;
const CLEAR_SCORE = 1.45;

const on = (line: Line, t: number) => line.at + line.slope * t;
const flat = (at: number): Line => ({ at, slope: 0 });

/**
 * Tell ink from paper, which yellows and darkens toward the spine in an old scan:
 * each part of the page has its own lightest tone. Every light pixel between two
 * drawings no further apart than a gutter also gets their distance, down and across.
 */
const readTones = ({ data, width: w, height: h }: ImageData) => {
  const [across, down] = [8, 12];
  const tiles = across * down;
  // The reader transfers the RGBA buffer. Writing one tone for every four
  // bytes read leaves the unread pixels ahead of us.
  const size = w * h;
  const plane = (i: number) => new Uint8Array(data.buffer, data.byteOffset + i * size, size);
  const tones = plane(0);
  const counts = new Uint32Array(tiles * 256);
  const column = Uint8Array.from({ length: w }, (_, x) => Math.floor((x * across) / w));
  for (let y = 0, i = 0; y < h; y++) {
    const row = Math.floor((y * down) / h) * across;
    for (let x = 0; x < w; x++, i++) {
      const p = i * 4;
      tones[i] = (data[p]! * 77 + data[p + 1]! * 150 + data[p + 2]! * 29) >> 8;
      counts[(row + column[x]!) * 256 + tones[i]!]!++;
    }
  }
  const lightest = (from: number, to: number) => {
    let tone = 256;
    for (let seen = 0; tone > 0 && seen < ((w * h) / tiles) * (to - from) * 0.03; ) {
      tone--;
      for (let tile = from; tile < to; tile++) seen += counts[tile * 256 + tone]!;
    }
    return tone;
  };
  // A part of the page can be all drawing.
  const least = lightest(0, tiles) * 0.8;
  // Once a tile's lightest tone is known its histogram can map all 256
  // shades to ink, faint lines or paper for every pixel in the tile.
  for (let tile = 0; tile < tiles; tile++) {
    const paper = Math.max(lightest(tile, tile + 1), least);
    for (let gray = 0; gray < 256; gray++) {
      const tone = gray / paper;
      counts[tile * 256 + gray] = tone >= 0.94 ? PAPER : tone >= 0.82 ? FAINT : INK;
    }
  }

  const cells = plane(1);
  const rim = Math.round(w * RIM);
  for (let y = 0, i = 0; y < h; y++) {
    const row = Math.floor((y * down) / h) * across;
    for (let x = 0; x < w; x++, i++) {
      const edge = x < rim || y < rim || x >= w - rim || y >= h - rim;
      cells[i] = edge ? PAPER : counts[(row + column[x]!) * 256 + tones[i]!]!;
    }
  }

  const reach = Math.round(h * MAX_GUTTER);
  const gapsAlong = (
    lines: number,
    start: number,
    length: number,
    step: number,
    gaps: Uint8Array,
  ) => {
    gaps.fill(0);
    for (let line = 0; line < lines; line++) {
      for (let i = 0, last = -1; i < length; i++) {
        if (cells[line * start + i * step] !== INK) continue;
        const gap = i - last - 1;
        if (last >= 0 && gap > 1 && gap <= reach)
          for (let k = last + 1; k < i; k++) gaps[line * start + k * step] = gap;
        last = i;
      }
    }
    return gaps;
  };
  return {
    cells,
    reach,
    down: gapsAlong(w, 1, h, w, plane(2)),
    across: gapsAlong(h, w, w, 1, plane(3)),
  };
};

/** Rows from the top down, then the columns of each in the reading direction, and so on. */
const inOrder = (regions: Region[], rtl: boolean, slack: number): Region[] | undefined => {
  if (regions.length < 2) return regions;
  for (const rows of [true, false]) {
    const [low, high, from, to] = rows ? ([0, 1, 2, 3] as const) : ([2, 3, 0, 1] as const);
    const center = (r: Region) => {
      const middle = (r[from].at + r[to].at) / 2;
      return on(r[low], middle) + on(r[high], middle);
    };
    // Lines are compared where two regions are nearest: a gutter that slants or
    // bends meets itself there, those of staggered panels don't.
    const isPast = (a: Region, b: Region) => {
      const start = Math.max(...[a, b].map((r) => on(r[from], a[high].at)));
      const end = Math.min(...[a, b].map((r) => on(r[to], a[high].at)));
      const nearest = (start + end) / 2;
      return on(a[high], nearest) <= on(b[low], nearest) + slack;
    };
    const sorted = [...regions].sort((a, b) => center(a) - center(b));
    const groups: Region[][] = [[]];
    sorted.forEach((region, i) => {
      groups.at(-1)!.push(region);
      const rest = sorted.slice(i + 1);
      if (rest.length && sorted.slice(0, i + 1).every((a) => rest.every((b) => isPast(a, b))))
        groups.push([]);
    });
    if (groups.length < 2) continue;
    // Two four-panel strips side by side are read one after the other.
    if (rows && rtl && groups.length === 4 && groups.every((row) => row.length === 2)) return;
    if (!rows && rtl) groups.reverse();
    const parts = groups.map((group) => inOrder(group, rtl, slack));
    return parts.some((part) => !part) ? undefined : parts.flatMap((part) => part!);
  }
  return;
};

/** The panels of a page in reading order. None if they can't be told apart. */
const findPanels = (image: ImageData, rtl: boolean): Panel[] => {
  const { width: w, height: h } = image;
  const { cells, reach, down, across } = readTones(image);
  // Of the gutters the page is cut along.
  const scores: number[] = [];

  /** The line that is most like a gutter, and how much: in doubt under 1. */
  const findGutter = ([top, bottom, left, right]: Region, rows: boolean) => {
    const [low, high, from, to] = rows ? [top, bottom, left, right] : [left, right, top, bottom];
    const [along, beside, gaps] = rows ? [1, w, down] : [w, 1, across];
    const least = rows ? h * MIN_HEIGHT : w * MIN_WIDTH;
    const ends = [0, rows ? h : w].flatMap((t) => [on(from, t), on(to, t)]);
    const start = Math.min(...ends.map((t) => on(low, t)));
    const end = Math.max(...ends.map((t) => on(high, t)));
    const middle = (start + end) / 2;
    const span = on(to, middle) - on(from, middle);
    const widths = new Uint32Array(reach + 1);
    let best: (Line & { score: number }) | undefined;

    const measure = (at: number, slope: number, first: number, last: number) => {
      const n = Math.floor((last - first) / 3) + 1;
      const cellAt = (i: number) => {
        const t = first + i * 3;
        return t * along + Math.round(at + slope * t) * beside;
      };
      // Two drawn ends are those of a window or a door frame.
      const nearEnd = Math.min(reach, (last - first) * 0.1) / 3;
      let headOpen = true;
      let tailOpen = true;
      for (let i = 0; i < nearEnd; i++) {
        if (headOpen && cells[cellAt(i)] === INK) headOpen = false;
        if (tailOpen && cells[cellAt(n - 1 - i)] === INK) tailOpen = false;
        if (!headOpen && !tailOpen) return 0;
      }
      // With one end drawn, even a uniform gap scores at most 1 / CLOSED_GUTTER.
      if ((!headOpen || !tailOpen) && (best?.score ?? 0) + MIN_GAIN >= 1 / CLOSED_GUTTER) return 0;
      // Most lines run through a drawing, which a quarter of the points tells.
      let hits = 0;
      for (let i = 0; i < n; i += 4) hits += Number(!!gaps[cellAt(i)]);
      if (hits < n * 0.08) return 0;
      widths.fill(0);
      let ink = 0;
      for (let i = 0; i < n; i++) {
        const cell = cellAt(i);
        widths[gaps[cell]!]!++;
        if (cells[cell] !== INK) continue;
        if (++ink > n * MAX_INK) return 0;
      }
      let even = 0;
      for (let width = 2; width <= reach; width++) {
        const slack = Math.max(1, Math.round(width * 0.15));
        let alike = 0;
        for (let k = Math.max(1, width - slack); k <= Math.min(reach, width + slack); k++)
          alike += widths[k]!;
        even = Math.max(even, alike / n);
      }
      const open = headOpen && tailOpen && ink <= n * OPEN_INK;
      if (even < (open ? OPEN_DOUBT : CLOSED_DOUBT)) return 0;
      return Math.max(open ? even / OPEN_GUTTER : 0, even / CLOSED_GUTTER);
    };

    const fits = (value: number, t: number) =>
      value - on(low, t) >= least && on(high, t) - value >= least;
    const steps = Math.floor((span * MAX_SLANT) / 3);
    for (let step = 0; step <= steps * 2; step++) {
      // Straight ones first: 0, 3, -3, 6, -6... pixels from end to end.
      const slope = ((step % 2 ? 3 : -3) * Math.ceil(step / 2)) / span;
      for (let at = start + least; at <= end - least; at += 2) {
        const origin = at - slope * ((on(from, at) + on(to, at)) / 2);
        const first = Math.ceil(on(from, at - (slope * span) / 2));
        const last = Math.floor(on(to, at + (slope * span) / 2)) - 1;
        if (!fits(origin + slope * first, first) || !fits(origin + slope * last, last)) continue;
        const score = measure(origin, slope, first, last);
        if (score > (best?.score ?? 0) + MIN_GAIN) best = { at: origin, slope, score };
      }
    }
    return best;
  };

  /** What is drawn in a region, up to `cell`, less the outer lines with little on them. */
  const bounds = ([top, bottom, left, right]: Region, cell: number, share: number) => {
    const columns = new Uint32Array(w);
    const rows = new Uint32Array(h);
    // A slanted edge reaches its highest or lowest point at one end.
    const first = Math.max(0, Math.ceil(Math.min(top.at, on(top, w - 1))));
    const last = Math.min(h, Math.max(bottom.at, on(bottom, w - 1)));
    const belowTop = Math.max(top.at, on(top, w - 1));
    const aboveBottom = Math.min(bottom.at, on(bottom, w - 1));
    for (let y = first; y < last; y++) {
      const end = Math.min(w, on(right, y));
      const start = Math.max(0, Math.ceil(on(left, y)));
      // Only rows that meet a slanted edge need to check it at each pixel.
      if (y >= belowTop && y < aboveBottom) {
        let count = 0;
        for (let x = start; x < end; x++) {
          const drawn = Number(cells[y * w + x]! <= cell);
          columns[x]! += drawn;
          count += drawn;
        }
        rows[y] = count;
        continue;
      }
      for (let x = start; x < end; x++) {
        if (cells[y * w + x]! > cell || y < on(top, x) || y >= on(bottom, x)) continue;
        columns[x]!++;
        rows[y]!++;
      }
    }
    const ends = (counts: Uint32Array, least: number) => {
      let [first, last] = [0, counts.length];
      while (first < last && counts[first]! <= least) first++;
      while (first < last && counts[last - 1]! <= least) last--;
      return [first, last] as const;
    };
    const length = ([first, last]: readonly [number, number]) => last - first;
    const [x0, x1] = ends(columns, length(ends(rows, 0)) * share);
    const [y0, y1] = ends(rows, length(ends(columns, 0)) * share);
    return { x0, x1, y0, y1, columns, rows };
  };

  const toPanel = (region: Region): Panel => {
    const [top, bottom, left, right] = region;
    const { x0, x1, y0, y1 } = bounds(region, FAINT, 0.01);
    const corners = (
      [
        [top, left],
        [bottom, left],
        [bottom, right],
        [top, right],
      ] as const
    ).map(([row, column]): [number, number] => {
      const x = on(column, row.at) / (1 - column.slope * row.slope);
      const within = (n: number, from: number, to: number) =>
        Math.min(1, Math.max(0, (n - from) / (to - from)));
      return [within(x, x0, x1), within(on(row, x), y0, y1)];
    });
    return { left: x0 / w, top: y0 / h, width: (x1 - x0) / w, height: (y1 - y0) / h, corners };
  };

  /** The straight edges of a region, brought in to what is drawn there. */
  const trim = (region: Region) => {
    const drawn = bounds(region, INK, 0.04);
    const { x0, x1, y0, y1 } = drawn;
    if (x1 <= x0 || y1 <= y0) return;
    const [top, bottom, left, right] = region;
    const edges: Region = [
      top.slope ? top : flat(Math.max(top.at, y0)),
      bottom.slope ? bottom : flat(Math.min(bottom.at, y1)),
      left.slope ? left : flat(Math.max(left.at, x0)),
      right.slope ? right : flat(Math.min(right.at, x1)),
    ];
    return { ...drawn, edges };
  };

  /**
   * Two staggered stacks can look like rows divided by one sloping gutter. Take
   * them apart first where a strip of paper runs all the way down between them.
   */
  const splitStacks = (
    [top, bottom, left, right]: Region,
    { x0, x1, y0, y1, columns, rows }: ReturnType<typeof bounds>,
  ): Region[] | undefined => {
    if (rows.subarray(y0, y1).includes(0)) return;
    const margin = Math.ceil(w * MIN_WIDTH);
    const strips: Line[] = [];
    for (let x = x0 + margin; x < x1 - margin; x++) {
      if (columns[x - 1] || columns[x] || columns[x + 1]) continue;
      strips.push(flat(x));
      const next = x + margin;
      while (!columns[x]) x++;
      x = Math.max(x, next);
    }
    if (!strips.length) return;
    const stacks = [...strips, right].map((end, i) =>
      split([top, bottom, strips[i - 1] ?? left, end]),
    );
    const dividers = strips.filter((strip, i) => {
      const before = stacks[i]?.filter((r) => r[3] === strip).slice(1);
      const after = stacks[i + 1]?.filter((r) => r[2] === strip).slice(1);
      // A row still meets at the strip.
      const meets = ([a]: Region) =>
        after!.some(([b]) => Math.abs(on(a, strip.at) - on(b, strip.at)) <= reach);
      return before?.length && after?.length && !before.some(meets);
    });
    if (!dividers.length) return;
    const parts =
      dividers.length === strips.length
        ? stacks
        : [...dividers, right].map((end, i) => split([top, bottom, dividers[i - 1] ?? left, end]));
    return parts.some((part) => !part) ? undefined : parts.flatMap((part) => part!);
  };

  /** Cut a region along its gutters until none is left. Nothing if one is in doubt. */
  const split = (region: Region): Region[] | undefined => {
    const drawn = trim(region);
    if (!drawn) return [];
    const stacks = splitStacks(region, drawn);
    if (stacks) return stacks;
    const [top, bottom, left, right] = region;
    for (const rows of [true, false]) {
      const gutter = findGutter(drawn.edges, rows);
      if (!gutter) continue;
      if (gutter.score < 1) return;
      scores.push(gutter.score);
      const first = split(rows ? [top, gutter, left, right] : [top, bottom, left, gutter]);
      const rest = split(rows ? [gutter, bottom, left, right] : [top, bottom, gutter, right]);
      return first && rest && [...first, ...rest];
    }
    return [region];
  };

  const page = trim([flat(0), flat(h), flat(0), flat(w)]);
  const regions = (page && split(page.edges)) ?? [];
  const panels = inOrder(regions, rtl, h * 0.02)?.map(toPanel) ?? [];
  const area = panels.reduce((sum, { width, height }) => sum + width * height, 0);
  const score = scores.reduce((sum, n) => sum + n, 0) / scores.length;
  const isClear = panels.length > 2 && area >= MIN_COVER && score >= CLEAR_SCORE;
  return isClear || (panels.length > 1 && area >= 0.5) ? panels : [];
};

type Request = { image: ImageData; rtl: boolean; port: MessagePort };

self.onmessage = ({ data: { image, rtl, port } }: MessageEvent<Request>) => {
  port.postMessage(findPanels(image, rtl));
};
