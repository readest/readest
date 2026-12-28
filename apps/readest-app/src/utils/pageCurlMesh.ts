// Paper model derived from eBoox 2.63's PageCurlGLSurface renderer:
// 64 parallel hinges, each rotating PI/65, over 0.7 of the leaf width.
// Clip at the hinges before deforming: a fixed rectangular grid cuts across
// diagonal creases and makes the paper wobble as those creases move.
type Point = [number, number];
const HINGES = 64;
const ANGLE = Math.PI / (HINGES + 1);

/** The fold line and bend of a leaf at `p`: 0 lies flat, 1 is turned. */
const foldAt = (width: number, p: number, grabY: number, spread: boolean) => {
  const leafWidth = spread ? width / 2 : width;
  const bend = 0.7 * leafWidth * (spread ? 1 - p * p : 1);
  // grabY encodes 0.5 + vertical finger displacement / page height.
  // eBoox biases a stationary finger by 10% of the page height.
  const slope = (0.2 - 2 * (grabY - 0.5)) * (1 - p);
  const norm = Math.hypot(1, slope);
  return {
    leafWidth,
    origin: width - leafWidth,
    nx: 1 / norm,
    ny: slope / norm,
    fold: leafWidth - (leafWidth + bend) * p,
    step: bend / HINGES / norm,
  };
};

/** Where paper `s` past the fold lies: along the page, and above it. */
const bendAt = (s: number, step: number) => {
  const turns = Math.min(HINGES, Math.floor(s / step + 1e-7));
  const angle = turns * ANGLE;
  // Sum the 64 rigid strips analytically; the remaining distance is
  // on the last strip (or on the flat, fully turned back).
  const sum = (step * Math.sin(angle / 2)) / Math.sin(ANGLE / 2);
  return {
    x: sum * Math.cos((angle - ANGLE) / 2) + (s - turns * step) * Math.cos(angle),
    z: sum * Math.sin((angle - ANGLE) / 2) + (s - turns * step) * Math.sin(angle),
    angle,
  };
};

// The hinge where the roll has made a quarter turn: its outline seen from above.
const OUTLINE_HINGE = 33;

/**
 * Where the leaf's free edge, or the `outline` of its roll, shows across the
 * page at `row` down the screen, both in page sizes.
 */
const leadingEdge = (
  { leafWidth, origin, nx, ny, fold, step }: ReturnType<typeof foldAt>,
  width: number,
  height: number,
  row: number,
  outline: boolean,
) => {
  let shown = 0;
  // A tilted fold and the camera, level with the page's bottom, both carry
  // lifted paper up the page: close in on the paper that shows at `row`,
  // rather than the paper that lay there. Once the whole edge has left that
  // height, its nearest corner is followed.
  let y = row * height;
  for (let i = 0; i < 8; i++) {
    let x = leafWidth;
    let s = (x - fold) * nx + (y - height / 2) * ny;
    let ds = ny;
    if (outline && s > OUTLINE_HINGE * step) {
      x -= (s - OUTLINE_HINGE * step) / nx;
      s = OUTLINE_HINGE * step;
      ds = 0;
    }
    const bent = s > 0 ? bendAt(s, step) : { x: s, z: 0, angle: 0 };
    const depth = 1 - (2 * bent.z) / (7 * width);
    shown = 0.5 + ((origin + x - (s - bent.x) * nx) / width - 0.5) / depth;
    const up = (y - (s - bent.x) * ny - height) / depth;
    // Newton's step: plain ones close in too slowly on a steep fold.
    const slope =
      (1 -
        (1 - Math.cos(bent.angle)) * ny * ds +
        (2 * up * Math.sin(bent.angle) * ds) / (7 * width)) /
      depth;
    y += ((row - 1) * height - up) / Math.max(0.1, slope);
    if (!outline) y = Math.max(0, Math.min(height, y));
  }
  return shown;
};

/**
 * The pose of a dragged leaf whose edge has moved as far as the finger:
 * `distance`, in page widths. The finger went down at `row` (0 is the top),
 * and the edge is followed at that height. It is the leaf's free edge, except
 * for a single page coming back, whose free edge is off the page for most of
 * the way: the outline of its roll leads that one in from the spine.
 */
export function curlFollowing(
  width: number,
  height: number,
  distance: number,
  grabY: number,
  row: number,
  forward: boolean,
  columns: number,
) {
  const spread = columns >= 2;
  // Tilt the fold in over the first half leaf. Tilted from the start, it
  // would throw the far corner well ahead of the finger.
  const tilt = Math.min(1, distance * (spread ? 4 : 2));
  const tilted = 0.6 + (grabY - 0.6) * tilt;
  const target = forward ? 1 - distance : distance;
  let flat = 0;
  let turned = target < 1 ? 1 : 0;
  for (let i = 0; i < 24; i++) {
    const p = (flat + turned) / 2;
    const leaf = foldAt(width, p, tilted, spread);
    const shown = leadingEdge(leaf, width, height, row, !forward && !spread);
    if (shown > target) flat = p;
    else turned = p;
  }
  return { progress: forward ? turned : 1 - turned, grabY: tilted };
}

/** Clip the source leaf at each hinge and emit perspective-ready textured triangles. */
export function buildPageCurlMesh(
  width: number,
  height: number,
  progress: number,
  grabY: number,
  rtl: boolean,
  columns: number,
  includeInnerColumn = true,
): Float32Array {
  const p = Math.max(0, Math.min(1, progress));
  const spread = columns >= 2;
  const { leafWidth, origin, nx, ny, fold, step } = foldAt(width, p, grabY, spread);
  const vertices: number[] = [];
  const distance = ([x, y]: Point) => (x - fold) * nx + (y - height / 2) * ny;

  const clip = (polygon: Point[], edge: number, above: boolean): Point[] => {
    const result: Point[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!;
      const b = polygon[(i + 1) % polygon.length]!;
      const da = distance(a) - edge;
      const db = distance(b) - edge;
      const insideA = above ? da >= 0 : da <= 0;
      const insideB = above ? db >= 0 : db <= 0;
      if (insideA) result.push(a);
      if (insideA !== insideB) {
        const t = da / (da - db);
        result.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    return result;
  };

  const vertex = ([x, y]: Point, deform: boolean) => {
    const sourceX = origin + x;
    let px = sourceX;
    let py = y;
    let z = 0;
    let shade = 0;
    const s = distance([x, y]);
    if (deform && p > 0 && s > 0) {
      if (step < 1e-6) {
        px -= 2 * s * nx;
        py -= 2 * s * ny;
      } else {
        const bent = bendAt(s, step);
        z = bent.z;
        px -= (s - bent.x) * nx;
        py -= (s - bent.x) * ny;
        const band = Math.min(HINGES, s / step);
        shade = Math.max(0, 0.25 - Math.abs(0.25 - band / 128));
      }
    }
    // UV, deformed page position, and the hinge shading coefficient.
    vertices.push(
      (rtl ? width - sourceX : sourceX) / width,
      y / height,
      rtl ? width - px : px,
      py,
      z,
      shade,
    );
  };
  const emit = (polygon: Point[], deform: boolean) => {
    for (let i = 1; i + 1 < polygon.length; i++) {
      for (const point of [polygon[0]!, polygon[i]!, polygon[i + 1]!]) vertex(point, deform);
    }
  };
  const rect: Point[] = [
    [0, 0],
    [leafWidth, 0],
    [leafWidth, height],
    [0, height],
  ];
  if (spread && includeInnerColumn)
    emit(
      [
        [-origin, 0],
        [0, 0],
        [0, height],
        [-origin, height],
      ],
      false,
    );
  if (p === 0) emit(rect, false);
  else if (!spread && p === 1) return new Float32Array();
  else if (step < 1e-6) emit(rect, true);
  else {
    emit(clip(rect, 0, false), true);
    for (let band = 0; band < HINGES; band++) {
      emit(clip(clip(rect, band * step, true), (band + 1) * step, false), true);
    }
    emit(clip(rect, HINGES * step, true), true);
  }
  return new Float32Array(vertices);
}
