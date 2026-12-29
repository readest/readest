import type { Crop } from '../app/reader/utils/pageMargins';

// Trace connected ink rather than treating a speech balloon as a gutter.
// A blank border lets all eight neighbours be checked even at the page edge.
function frames({ data, width, height }: ImageData) {
  const stride = width + 2;
  const mask = new Uint8Array(stride * (height + 2));
  let ink = 0;
  let p = 0;
  for (let y = 1; y <= height; y++) {
    for (let x = 1; x <= width; x++, p += 4) {
      if (data[p]! + data[p + 1]! + data[p + 2]! < 585) {
        mask[y * stride + x] = 1;
        ink++;
      }
    }
  }
  // Each ink pixel can enter the queue only once.
  const queue = new Int32Array(ink);
  const found: Crop[] = [];
  for (let i = stride; i < mask.length - stride; i++) {
    if (!mask[i]) continue;
    let left = width,
      right = 0,
      top = height,
      bottom = 0,
      tail = 1;
    mask[i] = 0;
    queue[0] = i;
    for (let k = 0; k < tail; k++) {
      const a = queue[k]!,
        x = (a % stride) - 1,
        y = Math.floor(a / stride) - 1;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let r = a - stride; r <= a + stride; r += stride) {
        for (let j = r - 1; j <= r + 1; j++) {
          if (!mask[j]) continue;
          mask[j] = 0;
          queue[tail++] = j;
        }
      }
    }
    // Keep long, narrow strips until we know whether they sit inside a
    // larger panel. Discarding one at the page edge could skip a panel.
    if (
      right - left < width * 0.25 &&
      bottom - top < height * 0.25 &&
      (right - left < width * 0.12 || bottom - top < height * 0.1 || tail < width * height * 0.002)
    )
      continue;
    found.push({ left, top, width: right - left + 1, height: bottom - top + 1 });
  }
  return found.filter(
    (a) =>
      !found.some(
        (b) =>
          a !== b &&
          a.left >= b.left &&
          a.top >= b.top &&
          a.left + a.width <= b.left + b.width &&
          a.top + a.height <= b.top + b.height,
      ),
  );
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
function bands(boxes: Crop[], horizontal: boolean, extent: number) {
  const start = (b: Crop) => (horizontal ? b.top : b.left);
  const end = (b: Crop) => start(b) + (horizontal ? b.height : b.width);
  const groups: Crop[][] = [];
  let edge = 0;
  for (const b of [...boxes].sort((a, b) => start(a) - start(b))) {
    const gap = (start(b) - edge) / extent;
    // Slanted frames can overlap slightly across columns. A row break
    // still needs a clear horizontal gutter.
    if (groups.length === 0 || (horizontal ? gap > 0 : gap >= -0.04)) {
      if (groups.length && ((horizontal && gap < 0.003) || gap > 0.06)) return [];
      groups.push([]);
    }
    groups.at(-1)!.push(b);
    edge = Math.max(edge, end(b));
  }
  return groups;
}

function readRows(image: ImageData, rtl: boolean): Crop[] {
  const { data, width: w, height: h } = image;
  const boxes = frames(image);
  if (boxes.length < 2 || boxes.length > 12) return [];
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
  const ordered: Crop[] = [];
  for (const row of rows) {
    const columns = bands(row, false, w);
    if (
      !columns.length ||
      row.every((b) => b.left > w * 0.18) ||
      row.every((b) => b.left + b.width < w * 0.82)
    )
      return [];
    if (rtl) columns.reverse();
    for (const column of columns) {
      if (top(column) - top(row) > h * 0.1 || bottom(row) - bottom(column) > h * 0.04) return [];
      if (column.length > 1) {
        const stack = bands(column, true, h);
        if (stack.length !== column.length) return [];
        ordered.push(...stack.flat());
      } else ordered.push(column[0]!);
    }
  }
  for (const b of boxes) {
    const start = 4 * (b.top * w + b.left);
    if (
      divided(data, start, b.width, b.height, 4, 4 * w, w) ||
      divided(data, start, b.height, b.width, 4 * w, 4, h)
    )
      return [];
  }
  return ordered.map((b) => ({
    left: b.left / w,
    top: b.top / h,
    width: b.width / w,
    height: b.height / h,
  }));
}

const worker = self as unknown as DedicatedWorkerGlobalScope;
worker.onmessage = ({ data: { image, rtl } }: MessageEvent<{ image: ImageData; rtl: boolean }>) => {
  worker.postMessage(readRows(image, rtl));
};
