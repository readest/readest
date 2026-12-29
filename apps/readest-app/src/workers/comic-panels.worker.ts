import type { Panel } from '../app/reader/utils/comicPanels';
import type { Crop } from '../app/reader/utils/pageMargins';

const spanBits = 10;
const spanMask = (1 << spanBits) - 1;

type Frame = Crop & { runs: Int32Array; marks?: Int32Array[] };

function contains(b: Crop, a: Crop) {
  return (
    a.left >= b.left &&
    a.top >= b.top &&
    a.left + a.width <= b.left + b.width &&
    a.top + a.height <= b.top + b.height
  );
}

// Trace connected ink rather than treating a speech balloon as a gutter.
// A blank border lets all eight neighbours be checked even at the page edge.
function frames({ data, width, height }: ImageData) {
  const stride = width + 2;
  const mask = new Uint8Array(stride * (height + 2));
  let runs = 0;
  let p = 0;
  for (let y = 1; y <= height; y++) {
    for (let x = 1; x <= width; x++, p += 4) {
      if (data[p]! + data[p + 1]! + data[p + 2]! < 585) {
        mask[y * stride + x] = 1;
        if (!mask[y * stride + x - 1]) runs++;
      }
    }
  }
  // Store each horizontal ink run once. Neighbouring rows only need to be
  // scanned across the run and one extra pixel at each end for diagonals.
  // The sample is at most 896 pixels wide. Ten low bits hold the run's
  // span, leaving enough room for its start index in the same word.
  let queue = new Int32Array(runs);
  const marks: Frame[] = [];
  const found: Frame[] = [];
  let left = width,
    right = 0,
    top = height,
    bottom = 0,
    tail = 0,
    ink = 0;
  function enqueue(p: number) {
    let start = p;
    while (mask[start - 1]) mask[--start] = 0;
    do {
      mask[p++] = 0;
    } while (mask[p]);
    p--;
    queue[tail++] = (start << spanBits) | (p - start);
    ink += p - start + 1;
    const y = Math.floor(start / stride) - 1;
    left = Math.min(left, (start % stride) - 1);
    right = Math.max(right, (p % stride) - 1);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    return p;
  }
  for (let i = stride; i < mask.length - stride; i++) {
    if (!mask[i]) continue;
    left = width;
    right = 0;
    top = height;
    bottom = 0;
    tail = 0;
    ink = 0;
    enqueue(i);
    for (let k = 0; k < tail; k++) {
      const start = queue[k]! >>> spanBits;
      const last = start + (queue[k]! & spanMask);
      for (let offset = -stride; offset <= stride; offset += 2 * stride) {
        const end = last + offset + 1;
        for (let p = start + offset - 1; p <= end; p++) {
          if (mask[p]) p = enqueue(p);
        }
      }
    }
    // Keep long, narrow strips until we know whether they sit inside a
    // larger panel. Discarding one at the page edge could skip a panel.
    const small =
      right - left < width * 0.25 &&
      bottom - top < height * 0.25 &&
      (right - left < width * 0.12 || bottom - top < height * 0.1 || ink < width * height * 0.002);
    if (small && ink < width * height * 0.00008) continue;
    (small ? marks : found).push({
      left,
      top,
      width: right - left + 1,
      height: bottom - top + 1,
      runs: queue.subarray(0, tail),
    });
    queue = queue.subarray(tail);
  }
  const boxes = found.filter((a) => !found.some((b) => b !== a && contains(b, a)));
  if (boxes.length < 2 || boxes.length > 12) return [];
  const foot = Math.max(...boxes.map((b) => b.top + b.height));
  const columns = boxes.filter((b) => b.top + b.height > foot - height * 0.04).length > 1;
  for (const mark of marks) {
    // A printed page number below the last row shouldn't extend one column.
    if (
      columns &&
      mark.top > Math.max(foot, height * 0.92) &&
      mark.width <= 3 * mark.height &&
      mark.height < height * 0.025
    )
      continue;
    // A diagonal clip can cut lettering even within the frame's rectangle.
    // Only extend the outline if the mark belongs to a single frame.
    const owner = boxes.find((b) => contains(b, mark));
    if (owner) {
      if (!boxes.some((b) => b !== owner && contains(b, mark)))
        (owner.marks ??= []).push(mark.runs);
      continue;
    }
    const distance = (b: Crop) =>
      Math.max(
        0,
        b.left - mark.left - mark.width,
        mark.left - b.left - b.width,
        b.top - mark.top - mark.height,
        mark.top - b.top - b.height,
      );
    let b: Frame | undefined;
    let closest = width * 0.05;
    for (const candidate of boxes) {
      const d = distance(candidate);
      if (d < closest) {
        b = candidate;
        closest = d;
      }
    }
    if (!b) continue;
    (b.marks ??= []).push(mark.runs);
    const right = Math.max(mark.left + mark.width, b.left + b.width),
      bottom = Math.max(mark.top + mark.height, b.top + b.height);
    b.top = Math.min(b.top, mark.top);
    b.left = Math.min(b.left, mark.left);
    b.width = right - b.left;
    b.height = bottom - b.top;
  }
  return boxes;
}

// Near-parallel dark edges on both sides of a white strip can be a panel
// border crossed by lettering. Don't present both drawings as one panel.
function divided(
  data: Uint8ClampedArray,
  origin: number,
  span: number,
  length: number,
  step: number,
  along: number,
  extent: number,
) {
  const inset = Math.ceil(extent * 0.1);
  const reach = step * Math.ceil(extent * 0.009);
  const light = (p: number) => data[p]! + data[p + 1]! + data[p + 2]!;
  for (let i = inset; i < span - inset; i++) {
    let bounded = 0,
      dark = 0,
      run = 0,
      longest = 0;
    let p = origin + i * step;
    for (let j = 0; j < length; j++, p += along) {
      // Even if every remaining pixel belongs to a gutter, its longest
      // run cannot exceed the total number of bounded pixels.
      if ((j & 31) === 0 && 2 * (bounded + length - j) < length * 0.75) break;
      const value = light(p);
      if (value < 450) dark++;
      if (value > 660) {
        let l = step,
          r = step;
        while (l <= reach && light(p - l) > 500) l += step;
        while (r <= reach && light(p + r) > 500) r += step;
        if (l <= reach && r <= reach) {
          bounded++;
          longest = Math.max(longest, ++run);
          continue;
        }
      }
      run = 0;
    }
    if (bounded + longest - dark * 0.5 >= length * 0.75) return true;
  }
  return false;
}

// A full gutter splits a page into rows. Within each row a tall panel
// can sit next to a stack of smaller ones, read from the top down.
function bands<T extends Crop>(boxes: T[], horizontal: boolean, extent: number) {
  const start = (b: Crop) => (horizontal ? b.top : b.left);
  const end = (b: Crop) => start(b) + (horizontal ? b.height : b.width);
  const groups: T[][] = [];
  let edge = 0;
  for (const b of [...boxes].sort((a, b) => start(a) - start(b))) {
    const gap = (start(b) - edge) / extent;
    // Slanted borders can overlap in either projection.
    if (
      groups.length === 0 ||
      gap >= -Math.min(horizontal ? 0.06 : 0.18, (end(b) - start(b)) / (2 * extent))
    ) {
      if (groups.length && ((horizontal && gap >= 0 && gap < 0.003) || gap > 0.06)) return [];
      groups.push([]);
    }
    groups.at(-1)!.push(b);
    edge = Math.max(edge, end(b));
  }
  return groups;
}

// Where panel rectangles overlap, follow the outline of the connected frame.
// Each row contributes only its first and last ink pixel to the convex hull.
function outline(box: Frame, boxes: Crop[], w: number) {
  const { left, top, width, height } = box;
  // Preserve the entire rectangle outside shared strips. Detached lettering
  // and white corners may not belong to the frame's connected ink.
  let l = 0,
    r = width,
    t = 0,
    bottom = height;
  for (const b of boxes) {
    if (b === box) continue;
    const x = b.left - left,
      y = b.top - top;
    const dx = Math.min(width, x + b.width) - Math.max(0, x);
    const dy = Math.min(height, y + b.height) - Math.max(0, y);
    if (dx <= 0 || dy <= 0) continue;
    // Leave room for a pixel of antialiasing on each outline and a gap.
    if (dx < dy) {
      if (x < 0) l = Math.max(l, x + b.width + 3);
      else r = Math.min(r, x - 3);
    } else if (y < 0) t = Math.max(t, y + b.height + 3);
    else bottom = Math.min(bottom, y - 3);
  }
  if (!l && !t && r === width && bottom === height) return;
  const min = new Uint16Array(height).fill(width);
  const max = new Uint16Array(height);
  min.fill(Math.min(width, l), t, Math.max(0, bottom));
  max.fill(Math.max(0, r), t, Math.max(0, bottom));
  function addInk(runs: Int32Array) {
    for (let i = 0; i < runs.length; i++) {
      const p = runs[i]! >>> spanBits;
      const y = Math.floor(p / (w + 2)) - 1 - top;
      const x = (p % (w + 2)) - 1 - left;
      min[y] = Math.min(min[y]!, x);
      max[y] = Math.max(max[y]!, x + 1 + (runs[i]! & spanMask));
    }
  }
  addInk(box.runs);
  box.marks?.forEach(addInk);
  const hull: [number, number][] = [];
  function add(x: number, y: number) {
    while (hull.length >= 2) {
      const [ax, ay] = hull.at(-2)!;
      const [bx, by] = hull.at(-1)!;
      if ((bx - ax) * (y - ay) < (by - ay) * (x - ax)) break;
      hull.pop();
    }
    hull.push([x, y]);
  }
  for (let y = 0; y <= height; y++) {
    const x = Math.min(min[y - 1] ?? width, min[y] ?? width);
    if (x < width) add(Math.max(0, x - 1), y);
  }
  for (let y = height; y >= 0; y--) {
    const x = Math.max(max[y - 1] ?? 0, max[y] ?? 0);
    if (x > 0) add(Math.min(width, x + 1), y);
  }
  return hull.map(([x, y]): [number, number] => [x / width, y / height]);
}

function readRows(image: ImageData, rtl: boolean): Panel[] {
  const { data, width: w, height: h } = image;
  if (w > spanMask + 1 || h > spanMask + 1) return [];
  const boxes = frames(image);
  if (!boxes.length) return [];
  const rows = bands(boxes, true, h);
  if (!rows.length || (rows.length === 4 && rows.every((row) => row.length === 2))) return [];
  const top = (row: Crop[]) => Math.min(...row.map((b) => b.top));
  const bottom = (row: Crop[]) => Math.max(...row.map((b) => b.top + b.height));
  if (top(rows[0]!) > h * 0.18 || bottom(rows.at(-1)!) < h * 0.82) return [];
  if (
    boxes.some((b) => b.width < w * 0.12 || b.height < h * 0.1 || b.height > h * 0.75) ||
    boxes.reduce((area, b) => area + b.width * b.height, 0) < w * h * 0.5
  )
    return [];
  const ordered: typeof boxes = [];
  function order(row: typeof boxes): boolean {
    if (row.length === 1) {
      ordered.push(row[0]!);
      return true;
    }
    const columns = bands(row, false, w);
    if (columns.length < 2) return false;
    if (rtl) columns.reverse();
    for (const column of columns) {
      if (top(column) - top(row) > h * 0.1 || bottom(row) - bottom(column) > h * 0.04) return false;
      const stack = bands(column, true, h);
      if (!stack.length || !stack.every(order)) return false;
    }
    return true;
  }
  for (const row of rows) {
    if (row.every((b) => b.left > w * 0.18) || row.every((b) => b.left + b.width < w * 0.82))
      return [];
    if (!order(row)) return [];
  }
  for (const b of boxes) {
    const start = 4 * (b.top * w + b.left);
    if (
      divided(data, start, b.width, b.height, 4, 4 * w, w) ||
      divided(data, start, b.height, b.width, 4 * w, 4, h)
    )
      return [];
  }
  const panels = ordered.map((b) => ({
    left: b.left / w,
    top: b.top / h,
    width: b.width / w,
    height: b.height / h,
    outline: outline(b, boxes, w),
  }));
  for (const [i, a] of panels.entries()) {
    if (!a.outline) continue;
    for (const b of panels.slice(i + 1)) {
      if (b.outline && !separated(a, b) && !separated(b, a)) return [];
    }
  }
  return panels;
}

// A real gutter must separate the two visible polygons, even when slanted.
function separated(a: Panel, b: Panel) {
  return a.outline!.some(([x, y], i, points) => {
    const [u, v] = points[(i + 1) % points.length]!;
    const dx = (u - x) * a.width,
      dy = (v - y) * a.height;
    return b.outline!.every(
      ([p, q]) =>
        dx * (b.top + q * b.height - a.top - y * a.height) >=
        dy * (b.left + p * b.width - a.left - x * a.width),
    );
  });
}

const worker = self as unknown as DedicatedWorkerGlobalScope;
worker.onmessage = ({ data: { image, rtl } }: MessageEvent<{ image: ImageData; rtl: boolean }>) => {
  worker.postMessage(readRows(image, rtl));
};
