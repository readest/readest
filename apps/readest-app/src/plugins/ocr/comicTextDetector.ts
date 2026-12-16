import type { OcrBoundingBox } from '@/services/plugins/ocr';
import type { InferenceSession } from 'onnxruntime-web/webgpu';
import { loadModelAsset, MODELS_URL, type ModelAsset } from './modelAssets';
import { LazyModel } from './lazyModel';
import { createOnnxSession, loadOnnxRuntime, type OnnxRuntime } from './onnxRuntime';
import { createOcrCanvas } from './canvas';

// PP-OCRv6 tiny, fine-tuned on manga by Kellenok, Apache-2.0. It marks text lines.
const MODEL: ModelAsset = {
  url: `${MODELS_URL}/det/manga_det.onnx`,
  sha256: '110614e58c90a236b893fa4cfbaed22ae63805e48d1ab6f10d39af7f5c2a4a82',
  bytes: 968_914,
};

// The long side the model reads, and the pixels of a 3:4 page of it for long strips.
const INPUT_SIZE = 960;
const SMALL_COMIC_EDGE = 256;
// Document text is smaller than manga text, so the page is read larger.
const DOCUMENT_INPUT_SIZE = 1280;
// What the sides of the model's input are multiples of.
const INPUT_STEP = 32;
const LINE_THRESHOLD = 0.15;
const LINE_CONFIDENCE = 0.25;
// How far a line is grown out of what the model marks, as in its reference.
const UNCLIP = 1.5;
const MAXIMUM_LINES = 1_000;
// Sizes across lines, from the line they compare to; tuned on hand-checked manga pages
// and 200 balloons of JMangaBench_Read.
const SMALLEST_LINE = 10;
const SAME_SIZE = 0.6;
const BLOCK_GAP = 1;
const PIECE_OFFSET = 0.25;
const PIECE_OVERLAP = 0.25;
const PIECE_GAP = 0.5;
const FURIGANA_SMALLEST = 0.3;
const FURIGANA_LARGEST = 0.6;
const FURIGANA_GAP = 0.05;
const FURIGANA_ALONG = 0.6;
// Pixels are read in blue, green and red, less the ImageNet mean and over its
// deviation in that order. The model's reference pairs blue with red's mean, which
// read 7.7% of characters wrong on hand-checked pages to this order's 3.8%, and the
// same on 600 balloons of JMangaBench_Read.
const PIXEL_VALUES = [0.406, 0.456, 0.485].map((mean, channel) =>
  Float32Array.from(
    { length: 256 },
    (_, value) => (value / 255 - mean) / [0.225, 0.224, 0.229][channel]!,
  ),
);

export interface ComicPageSize {
  width: number;
  height: number;
}

export interface ComicPoint {
  x: number;
  y: number;
}

export interface ComicTextLine {
  polygon: readonly ComicPoint[];
  box: OcrBoundingBox;
  score: number;
  vertical: boolean;
}

export interface ComicTextBlock {
  box: OcrBoundingBox;
  vertical: boolean;
  lines: readonly ComicTextLine[];
}

interface LineComponent {
  count: number;
  sum: number;
  minX: number;
  maxX: number;
  minY: number;
  /** The leftmost and rightmost pixel of each row, from `minY`. */
  edges: number[];
}

export const comicScale = ({ width, height }: ComicPageSize, size = INPUT_SIZE) =>
  Math.max(width, height) > 2 * Math.min(width, height)
    ? Math.min(1, Math.sqrt((0.75 * size * size) / (width * height)))
    : size / Math.max(width, height);

/** The size the model reads the page at. */
const getInputSize = (page: ComicPageSize, options: DetectOptions = {}): ComicPageSize => {
  const size = options.document ? DOCUMENT_INPUT_SIZE : INPUT_SIZE;
  const scale = options.compact
    ? Math.max(1, SMALL_COMIC_EDGE / Math.max(page.width, page.height))
    : comicScale(page, size);
  const side = (value: number) =>
    Math.max(INPUT_STEP, Math.round((value * scale) / INPUT_STEP) * INPUT_STEP);
  return { width: side(page.width), height: side(page.height) };
};

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value));

const mapInputPoint = (
  x: number,
  y: number,
  page: ComicPageSize,
  input: ComicPageSize,
): ComicPoint => ({
  x: clamp((x * page.width) / input.width, 0, page.width),
  y: clamp((y * page.height) / input.height, 0, page.height),
});

const unionBoxes = (boxes: readonly OcrBoundingBox[]): OcrBoundingBox => ({
  xMin: Math.min(...boxes.map((box) => box.xMin)),
  yMin: Math.min(...boxes.map((box) => box.yMin)),
  xMax: Math.max(...boxes.map((box) => box.xMax)),
  yMax: Math.max(...boxes.map((box) => box.yMax)),
});

/**
 * The smallest rectangle around the points, as four corners from the top left, grown
 * on each side by `unclip` times its area over its perimeter.
 */
const enclose = (
  points: readonly ComicPoint[],
  unclip = 0,
): { polygon: ComicPoint[]; vertical: boolean } => {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const hull: ComicPoint[] = [];
  for (const chain of [sorted, [...sorted].reverse()]) {
    const start = hull.length;
    for (const point of chain) {
      while (hull.length >= start + 2) {
        const a = hull[hull.length - 2]!;
        const b = hull[hull.length - 1]!;
        if ((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) > 0) break;
        hull.pop();
      }
      hull.push(point);
    }
    hull.pop();
  }

  // Rotating calipers visit each support point once per axis around the hull.
  const supports = [0, 0, 0, 0];
  let area = Number.POSITIVE_INFINITY;
  let ux = 1;
  let uy = 0;
  let minU = 0;
  let maxU = 0;
  let minV = 0;
  let maxV = 0;
  for (let edge = 0; edge < hull.length; edge += 1) {
    const a = hull[edge]!;
    const b = hull[(edge + 1) % hull.length]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const dx = (b.x - a.x) / length;
    const dy = (b.y - a.y) / length;
    const bounds = [
      [dx, dy],
      [-dx, -dy],
      [-dy, dx],
      [dy, -dx],
    ].map(([x, y], axis) => {
      const dot = (index: number) => hull[index]!.x * x! + hull[index]!.y * y!;
      let support = supports[axis]!;
      if (edge === 0) {
        for (let index = 1; index < hull.length; index += 1) {
          if (dot(index) > dot(support)) support = index;
        }
      } else {
        while (dot((support + 1) % hull.length) > dot(support) + 1e-9) {
          support = (support + 1) % hull.length;
        }
      }
      supports[axis] = support;
      return dot(support);
    });
    const candidateArea = (bounds[0]! + bounds[1]!) * (bounds[2]! + bounds[3]!);
    if (candidateArea < area) {
      area = candidateArea;
      ux = dx;
      uy = dy;
      [maxU, minU, maxV, minV] = [bounds[0]!, -bounds[1]!, bounds[2]!, -bounds[3]!];
    }
  }
  const vx = -uy;
  const vy = ux;
  const width = Math.max(1, maxU - minU + 1);
  const height = Math.max(1, maxV - minV + 1);
  const unclipDistance = (width * height * unclip) / (2 * (width + height));
  minU -= unclipDistance;
  maxU += unclipDistance;
  minV -= unclipDistance;
  maxV += unclipDistance;
  const corners = [
    { x: ux * minU + vx * minV, y: uy * minU + vy * minV },
    { x: ux * maxU + vx * minV, y: uy * maxU + vy * minV },
    { x: ux * maxU + vx * maxV, y: uy * maxU + vy * maxV },
    { x: ux * minU + vx * maxV, y: uy * minU + vy * maxV },
  ];
  // Clockwise on the page from the top left corner, at any slant under 45 degrees.
  const centerX = corners.reduce((sum, { x }) => sum + x, 0) / 4;
  const centerY = corners.reduce((sum, { y }) => sum + y, 0) / 4;
  corners.sort(
    (left, right) =>
      Math.atan2(left.y - centerY, left.x - centerX) -
      Math.atan2(right.y - centerY, right.x - centerX),
  );
  const first = corners.reduce(
    (best, corner, index) =>
      corner.x + corner.y < corners[best]!.x + corners[best]!.y ? index : best,
    0,
  );
  const polygon = [...corners.slice(first), ...corners.slice(0, first)];
  const vertical = width >= height ? Math.abs(uy) > Math.abs(ux) : Math.abs(vy) > Math.abs(vx);
  return { polygon, vertical };
};

const componentPolygon = (
  component: LineComponent,
  page: ComicPageSize,
  input: ComicPageSize,
): { polygon: ComicPoint[]; vertical: boolean } => {
  // Row endpoints preserve the pixel hull without sorting every foreground pixel.
  const { edges, minY } = component;
  const endpoints: ComicPoint[] = [];
  for (let index = 0; index < edges.length; index += 2) {
    const y = minY + index / 2;
    endpoints.push({ x: edges[index]!, y });
    if (edges[index + 1] !== edges[index]) endpoints.push({ x: edges[index + 1]!, y });
  }
  const { polygon, vertical } = enclose(endpoints, UNCLIP);
  return {
    polygon: polygon.map(({ x, y }) => mapInputPoint(x, y, page, input)),
    vertical,
  };
};

const getLineBox = (polygon: readonly ComicPoint[]): OcrBoundingBox => ({
  xMin: Math.min(...polygon.map((point) => point.x)),
  yMin: Math.min(...polygon.map((point) => point.y)),
  xMax: Math.max(...polygon.map((point) => point.x)),
  yMax: Math.max(...polygon.map((point) => point.y)),
});

/**
 * The connected areas above the threshold, in the order their first pixel is
 * met. Rows are read once into runs of pixels, which join the runs they touch in
 * the row above.
 */
const findLineComponents = (map: Float32Array, width: number): LineComponent[] => {
  // Each run's first pixel, the pixel after its last, its sum, and an earlier run
  // of the same area (itself for the first).
  const starts: number[] = [];
  const ends: number[] = [];
  const sums: number[] = [];
  const parents: number[] = [];
  const findRoot = (run: number): number => {
    while (parents[run] !== run) run = parents[run] = parents[parents[run]!]!;
    return run;
  };
  let rowAbove = 0;
  for (let y = 0; y * width < map.length; y += 1) {
    const row = starts.length;
    const rowEnd = (y + 1) * width;
    let above = rowAbove;
    for (let pixel = y * width; pixel < rowEnd; pixel += 1) {
      if (!(map[pixel]! > LINE_THRESHOLD)) continue;
      const start = pixel;
      let sum = 0;
      for (; pixel < rowEnd && map[pixel]! > LINE_THRESHOLD; pixel += 1) sum += map[pixel]!;
      let root = starts.length;
      starts.push(start);
      ends.push(pixel);
      sums.push(sum);
      parents.push(root);
      while (above < row && ends[above]! + width < start) above += 1;
      for (let run = above; run < row && starts[run]! + width <= pixel; run += 1) {
        const other = findRoot(run);
        const first = Math.min(root, other);
        parents[root] = parents[other] = root = first;
      }
    }
    rowAbove = row;
  }

  const components = new Map<number, LineComponent>();
  for (let run = 0; run < starts.length; run += 1) {
    const root = findRoot(run);
    const y = Math.floor(starts[run]! / width);
    const left = starts[run]! - y * width;
    const right = ends[run]! - 1 - y * width;
    let component = components.get(root);
    if (!component) {
      component = {
        count: 0,
        sum: 0,
        minX: left,
        maxX: right,
        minY: y,
        edges: [],
      };
      components.set(root, component);
    }
    component.count += right - left + 1;
    component.sum += sums[run]!;
    component.minX = Math.min(component.minX, left);
    component.maxX = Math.max(component.maxX, right);
    const edge = (y - component.minY) * 2;
    component.edges[edge] ??= left;
    component.edges[edge + 1] = right;
  }
  return [...components.values()];
};

/** Extract oriented DB text-line polygons. */
export const extractComicLines = (
  data: Float32Array,
  page: ComicPageSize,
  input = getInputSize(page),
  minimumScore = LINE_CONFIDENCE,
): ComicTextLine[] => {
  const lines: ComicTextLine[] = [];
  for (const component of findLineComponents(data, input.width)) {
    const score = component.sum / component.count;
    if (component.maxX === component.minX || component.edges.length === 2) continue;
    if (score < minimumScore) continue;
    const { polygon, vertical } = componentPolygon(component, page, input);
    const box = getLineBox(polygon);
    // Specks too small to read, left out before they can crowd out the lines.
    if (Math.min(box.xMax - box.xMin, box.yMax - box.yMin) < SMALLEST_LINE) continue;
    lines.push({ polygon, box, score, vertical });
  }
  return lines.sort((left, right) => right.score - left.score).slice(0, MAXIMUM_LINES);
};

const across = ({ box, vertical }: ComicTextLine) =>
  vertical ? box.xMax - box.xMin : box.yMax - box.yMin;

/** How far apart two lines are across, and how much they share along, their text. */
const relate = (line: ComicTextLine, other: ComicTextLine) => {
  const [a, b, along, alongEnd] = line.vertical
    ? (['xMin', 'xMax', 'yMin', 'yMax'] as const)
    : (['yMin', 'yMax', 'xMin', 'xMax'] as const);
  return {
    gap: Math.max(line.box[a], other.box[a]) - Math.min(line.box[b], other.box[b]),
    /** How far apart their middle lines are, across their text. */
    offset: (line.box[a] + line.box[b] - other.box[a] - other.box[b]) / 2,
    shared:
      Math.min(line.box[alongEnd], other.box[alongEnd]) -
      Math.max(line.box[along], other.box[along]),
  };
};

/** A line about as long as it is wide, such as one character, could go either way. */
const isSquare = ({ box }: ComicTextLine) =>
  Math.max(box.xMax - box.xMin, box.yMax - box.yMin) <
  1.5 * Math.min(box.xMax - box.xMin, box.yMax - box.yMin);

/** Whether most lines that aren't square are written down the page. */
const isVertical = (lines: readonly ComicTextLine[]) => {
  const firm = lines.some((line) => !isSquare(line))
    ? lines.filter((line) => !isSquare(line))
    : lines;
  return firm.filter((line) => line.vertical).length * 2 > firm.length;
};

/** `relate`, along whichever of the two lines has a clear direction. */
const relateAlong = (line: ComicTextLine, other: ComicTextLine) =>
  isSquare(line) && !isSquare(other) ? relate(other, line) : relate(line, other);

/** Whether two lines are written the same way, at a similar size. */
const alike = (line: ComicTextLine, other: ComicTextLine) =>
  (line.vertical === other.vertical || isSquare(line) || isSquare(other)) &&
  Math.min(across(line), across(other)) >= Math.max(across(line), across(other)) * SAME_SIZE;

/** The groups of items that a pair rule joins, directly or through others. */
const cluster = <T>(items: readonly T[], joins: (item: T, other: T) => boolean): T[][] => {
  const parents = items.map((_, index) => index);
  const find = (index: number): number =>
    parents[index] === index ? index : (parents[index] = find(parents[index]!));
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (joins(items[i]!, items[j]!)) parents[find(i)] = find(j);
    }
  }
  const groups = new Map<number, T[]>();
  items.forEach((item, index) =>
    groups.set(find(index), [...(groups.get(find(index)) ?? []), item]),
  );
  return [...groups.values()];
};

export interface DetectOptions {
  signal?: AbortSignal;
  compact?: boolean;
  /** Leaves furigana out, and reads manga pages from the right. */
  japanese?: boolean;
  /** Reads rows from the right, as in Arabic. */
  rightToLeft?: boolean;
  /** Reads a page of columns and paragraphs instead of manga panels. */
  document?: boolean;
}

/**
 * The lines in reading order: lines on one middle line make a column, columns go
 * from the right, or rows from the top, and the lines of each from its start.
 */
const sortLines = (
  lines: readonly ComicTextLine[],
  vertical: boolean,
  rightToLeft = false,
): ComicTextLine[] => {
  const middle = ({ box }: ComicTextLine) =>
    (vertical ? -(box.xMin + box.xMax) : box.yMin + box.yMax) / 2;
  const thickness = ({ box }: ComicTextLine) =>
    vertical ? box.xMax - box.xMin : box.yMax - box.yMin;
  const start = ({ box }: ComicTextLine) =>
    vertical ? box.yMin : rightToLeft ? -box.xMax : box.xMin;
  // Each column holds the lines within half a line of its first line's middle.
  const columns: ComicTextLine[][] = [];
  for (const line of [...lines].sort((left, right) => middle(left) - middle(right))) {
    const column = columns.at(-1);
    const anchor = column?.[0];
    if (
      anchor &&
      middle(line) - middle(anchor) < Math.max(thickness(line), thickness(anchor)) / 2
    ) {
      column.push(line);
    } else columns.push([line]);
  }
  return columns.flatMap((column) => column.sort((left, right) => start(left) - start(right)));
};

/**
 * Blocks of a document in reading order. Blocks side by side make columns and the
 * rest make rows: where a clear gap runs from top to bottom the page splits into
 * columns, unless no two of them share a row; otherwise into rows.
 */
const cutBlocks = (blocks: ComicTextBlock[], fromRight: boolean): ComicTextBlock[] => {
  if (blocks.length < 2) return blocks;
  const split = (low: 'xMin' | 'yMin', high: 'xMax' | 'yMax') => {
    const sorted = [...blocks].sort((left, right) => left.box[low] - right.box[low]);
    const parts: ComicTextBlock[][] = [[sorted[0]!]];
    let end = sorted[0]!.box[high];
    for (const block of sorted.slice(1)) {
      if (block.box[low] > end) parts.push([block]);
      else parts.at(-1)!.push(block);
      end = Math.max(end, block.box[high]);
    }
    return parts;
  };
  const span = (part: ComicTextBlock[]) => unionBoxes(part.map(({ box }) => box));
  const columns = split('xMin', 'xMax');
  const rows = split('yMin', 'yMax');
  const sideBySide = columns.some((column, index) =>
    columns.slice(index + 1).some((other) => {
      const [top, bottom] = [span(column), span(other)];
      return top.yMin < bottom.yMax && bottom.yMin < top.yMax;
    }),
  );
  if (columns.length > 1 && (sideBySide || rows.length < 2)) {
    if (fromRight) columns.reverse();
    return columns.flatMap((column) => cutBlocks(column, fromRight));
  }
  if (rows.length > 1) return rows.flatMap((row) => cutBlocks(row, fromRight));
  // Blocks that overlap both ways: top to bottom, then in reading direction.
  const start = ({ box }: ComicTextBlock) => (fromRight ? -box.xMax : box.xMin);
  return blocks.sort((left, right) => left.box.yMin - right.box.yMin || start(left) - start(right));
};

/**
 * The lines of each block, by their reading order. Lines written the same way, of
 * a similar size and side by side belong to one block. Furigana, a line beside a
 * line twice as large, is left out.
 */
export const groupComicLines = (
  lines: readonly ComicTextLine[],
  page: ComicPageSize,
  { japanese = false, rightToLeft = false, document = false }: DetectOptions = {},
): ComicTextBlock[] => {
  const text = lines.filter(
    (line) =>
      !japanese ||
      !lines.some((other) => {
        const size = across(line) / across(other);
        if (other.vertical !== line.vertical || size > FURIGANA_LARGEST || size < FURIGANA_SMALLEST)
          return false;
        const { gap, shared } = relate(line, other);
        // Furigana sits to the right of vertical text and above horizontal text.
        const side = line.vertical
          ? line.box.xMin > (other.box.xMin + other.box.xMax) / 2
          : line.box.yMax < (other.box.yMin + other.box.yMax) / 2;
        return (
          side &&
          gap < across(other) * FURIGANA_GAP &&
          shared >
            FURIGANA_ALONG *
              (line.vertical ? line.box.yMax - line.box.yMin : line.box.xMax - line.box.xMin)
        );
      }),
  );
  // Pieces of one line, on one middle line and one after the other along it, are
  // read as one line. Lines side by side overlap along, so they aren't pieces.
  const pieces = cluster(text, (line, other) => {
    if (isSquare(line) || isSquare(other) || !alike(line, other)) return false;
    const size = Math.max(across(line), across(other));
    const { shared, offset } = relate(line, other);
    return (
      Math.abs(offset) < size * PIECE_OFFSET &&
      shared < size * PIECE_OVERLAP &&
      shared > -size * PIECE_GAP
    );
  });
  const joined = pieces.map((group) => {
    if (group.length === 1) return group[0]!;
    // The pieces' own rectangle, so a slanted line stays slanted.
    const { polygon } = enclose(group.flatMap((line) => line.polygon));
    const score = group.reduce((sum, line) => sum + line.score, 0) / group.length;
    return {
      polygon,
      box: getLineBox(polygon),
      score,
      vertical: isVertical(group),
    };
  });
  // Lines with a clear direction make the blocks, and then each square line joins
  // the first block it sits beside, read that block's way.
  const nextTo = (line: ComicTextLine, other: ComicTextLine) => {
    if (!alike(line, other)) return false;
    const { gap, shared } = relateAlong(line, other);
    return gap < Math.max(across(line), across(other)) * BLOCK_GAP && shared > 0;
  };
  const groups = cluster(
    joined.filter((line) => !isSquare(line)),
    nextTo,
  );
  const loose: ComicTextLine[] = [];
  for (const square of joined.filter(isSquare)) {
    const group = groups.find((lines) => lines.some((line) => nextTo(line, square)));
    if (group) group.push(square);
    else loose.push(square);
  }
  groups.push(...cluster(loose, nextTo));
  const blocks = groups.map((group) => {
    const vertical = isVertical(group);
    return {
      box: unionBoxes(group.map((line) => line.box)),
      vertical,
      lines: sortLines(group, vertical, rightToLeft),
    };
  });
  if (document) {
    // Columns of vertical text are read from the right, as are rows in Arabic.
    const vertical = blocks.filter((block) => block.vertical).length * 2 > blocks.length;
    return cutBlocks(blocks, rightToLeft || vertical);
  }
  // A row of staggered columns can cross grid boundaries. Read from the
  // right if they all share a row and none covers its neighbour's centre.
  if (japanese && blocks.length > 1 && blocks.every((block) => block.vertical)) {
    const top = Math.max(...blocks.map(({ box }) => box.yMin));
    const columns = [...blocks].sort((a, b) => b.box.xMin - a.box.xMin);
    if (
      columns.every(({ box }, index) => {
        const right = columns[index - 1]?.box;
        return box.yMax > top && (!right || box.xMax < (right.xMin + right.xMax) / 2);
      })
    )
      return columns;
  }
  // Japanese and Arabic pages read from the right, whichever way their lines are written.
  const fromRight = japanese || rightToLeft;
  const gridWidth = page.width > page.height ? page.width / 2 : page.width;
  const weight = ({ box }: ComicTextBlock) => {
    const centerX = (box.xMin + box.xMax) / 2;
    const centerY = (box.yMin + box.yMax) / 2;
    const x = fromRight ? page.width - centerX : centerX;
    const column = Math.floor((x / gridWidth) * 3);
    const row = Math.floor((centerY / page.height) * 4);
    return (
      (row * 3 + column) * page.height * gridWidth +
      1.2 * (x - (column * gridWidth) / 3) +
      (centerY - (row * page.height) / 4) +
      (gridWidth !== page.width && column >= 3 ? page.height * gridWidth * 12 : 0)
    );
  };
  return blocks.sort((left, right) => weight(left) - weight(right));
};

const makeImageTensor = (pixels: Uint8ClampedArray): Float32Array => {
  const pixelCount = pixels.length / 4;
  const values = new Float32Array(pixelCount * 3);
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      values[channel * pixelCount + pixel] =
        PIXEL_VALUES[channel]![pixels[pixel * 4 + 2 - channel]!]!;
    }
  }
  return values;
};

interface Model {
  runtime: OnnxRuntime;
  session: InferenceSession;
}

const loadModel = async (
  signal: AbortSignal,
  onProgress?: (progress: number) => void,
): Promise<Model> => {
  const [runtime, model] = await Promise.all([
    loadOnnxRuntime(),
    loadModelAsset(MODEL, {
      signal,
      onProgress: (loaded) => onProgress?.(loaded / MODEL.bytes),
    }),
  ]);
  signal.throwIfAborted();
  return { runtime, session: await createOnnxSession(runtime, model) };
};

export class ComicTextDetector {
  readonly #model: LazyModel<Model>;

  constructor(options: { onDownloadProgress?: (progress: number) => void } = {}) {
    this.#model = new LazyModel(
      (signal) => loadModel(signal, options.onDownloadProgress),
      ({ session }) => session.release(),
    );
  }

  /** The text blocks of the page, in reading order. */
  detect(
    source: CanvasImageSource,
    page: ComicPageSize,
    options: DetectOptions = {},
  ): Promise<ComicTextBlock[]> {
    return this.#model.use((model) => this.#detect(model, source, page, options));
  }

  terminate(): Promise<void> {
    return this.#model.terminate();
  }

  async #detect(
    { runtime, session }: Model,
    source: CanvasImageSource,
    page: ComicPageSize,
    options: DetectOptions,
  ): Promise<ComicTextBlock[]> {
    options.signal?.throwIfAborted();
    const input = getInputSize(page, options);
    const canvas = createOcrCanvas(input.width, input.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Comic text detector could not create a canvas context');
    context.drawImage(source, 0, 0, input.width, input.height);
    const { data: pixels } = context.getImageData(0, 0, input.width, input.height);
    canvas.width = canvas.height = 0;
    const x = new runtime.Tensor('float32', makeImageTensor(pixels), [
      1,
      3,
      input.height,
      input.width,
    ]);
    const outputs = await session.run({ x });
    options.signal?.throwIfAborted();
    this.#model.throwIfTerminated();
    const map = outputs[session.outputNames[0]!]!.data as Float32Array;
    // Reject faint noise in manga without splitting thin strokes off a line.
    const minimum = options.japanese && !options.document ? 0.35 : LINE_CONFIDENCE;
    return groupComicLines(extractComicLines(map, page, input, minimum), page, options);
  }
}
