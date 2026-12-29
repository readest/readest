// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Renderer } from '@/types/view';
import { buildPageCurlMesh } from '@/utils/pageCurlMesh';
import {
  getSpreadTurn,
  type SpreadTurnKind,
  spreadFollowing,
  spreadPose,
} from '@/utils/pageSpread';

/** A renderer that has these pages loaded and shows the one at `at`. */
const showing = (pages: string[], at: number) =>
  ({ getPageTurnKey: (delta = 0) => pages[at + delta] ?? null }) as unknown as Renderer;

describe('pages of a spread turned one at a time (#10040)', () => {
  // Two chapters: one of three pages, one of four, then the page after the book.
  const pages = ['0:0', '0:1', '0:2', '1:0', '1:1', '1:2', '1:3', 'end'];

  it('pans within a spread and turns a leaf with a page on each side to the next one', () => {
    const forward = pages.slice(0, -1).map((_, at) => getSpreadTurn(showing(pages, at), true));
    expect(forward).toEqual([
      { kind: 'pan', facing: null },
      // The chapter ends on the page it lands on, which faces a blank one.
      { kind: 'leaf', facing: null },
      // From the first page of one spread to the first page of the next.
      { kind: 'stop', facing: null },
      { kind: 'pan', facing: null },
      { kind: 'leaf', facing: '1:3' },
      { kind: 'pan', facing: null },
      { kind: 'leaf', facing: null },
    ]);
    const backward = pages.map((_, at) => getSpreadTurn(showing(pages, at), false)).slice(1);
    expect(backward).toEqual([
      { kind: 'pan', facing: null },
      { kind: 'leaf', facing: '0:0' },
      { kind: 'stop', facing: null },
      { kind: 'pan', facing: null },
      { kind: 'leaf', facing: '1:0' },
      { kind: 'pan', facing: null },
      { kind: 'leaf', facing: '1:2' },
    ]);
  });

  it('leaves a turn onto a page without a name to the one-sided curl', () => {
    expect(getSpreadTurn(showing(['0:0'], 0), true)).toBeNull();
    expect(getSpreadTurn(showing([], 0), true)).toBeNull();
  });
});

describe('the leaf and the view of a two-sided turn', () => {
  const sizes = [
    [390, 844],
    [1180, 820],
  ] as const;

  /** Where the leaf's free edge shows on a spread, in view widths: its extremes over the page. */
  const edgeOf = (w: number, h: number, leaf: number, grabY: number) => {
    const mesh = buildPageCurlMesh(w * 2, h, leaf, grabY, false, 2, false);
    const shown: [number, number][] = [];
    for (let i = 0; i < mesh.length; i += 6) {
      if (mesh[i]! < 1 - 1e-6) continue;
      const depth = 1 - (2 * mesh[i + 4]!) / (14 * w);
      shown.push([1 + (mesh[i + 2]! / w - 1) / depth, 1 + (mesh[i + 3]! / h - 1) / depth]);
    }
    return shown;
  };

  it.each([true, false])('starts and ends on the two pages, forward %s', (forward) => {
    const pose = (kind: SpreadTurnKind, progress: number) =>
      spreadPose(kind, forward, progress, 0.5, 390, 844);
    const [first, second] = forward ? [1, 0] : [0, 1];
    expect(pose('leaf', 0)).toMatchObject({ leaf: forward ? 0 : 1, camera: first });
    expect(pose('leaf', 1)).toMatchObject({ leaf: forward ? 1 : 0, camera: second });
    expect(pose('pan', 0).camera).toBe(second);
    expect(pose('pan', 1).camera).toBe(first);
    expect(pose('stop', forward ? 1 : 0).leaf).toBe(1);
    for (const progress of [0, 0.3, 1]) expect(pose('stop', progress).camera).toBe(0);
  });

  it('shows the page underneath before it pans, and never pans past the leaf', () => {
    for (const [w, h] of sizes) {
      for (const forward of [true, false]) {
        const start = spreadPose('leaf', forward, 0.6, 0.5, w, h);
        expect(start.camera).toBe(forward ? 1 : 0);
        for (let progress = 0.61; progress < 1; progress += 0.01) {
          const { leaf, camera, grabY } = spreadPose('leaf', forward, progress, 0.5, w, h);
          for (const [x] of edgeOf(w, h, leaf, grabY)) {
            const label = `${w}x${h}, forward ${forward}, progress ${progress}`;
            if (forward) expect(x, label).toBeLessThanOrEqual(camera);
            else expect(x, label).toBeGreaterThanOrEqual(camera + 1);
          }
        }
      }
    }
  });

  it('keeps a leaf that stops on the page just out of the view before it turns', () => {
    for (const [w, h] of [...sizes, [360, 900]] as const) {
      // However far up or down the finger has moved.
      for (const dragged of [0.05, 0.5, 0.95]) {
        const { leaf, grabY } = spreadPose('stop', true, 0, dragged, w, h);
        const edge = Math.min(...edgeOf(w, h, leaf, grabY).map(([x]) => x));
        expect(edge, `${w}x${h}, grabbed at ${dragged}`).toBeGreaterThan(1);
        expect(edge, `${w}x${h}, grabbed at ${dragged}`).toBeLessThan(1.1);
      }
    }
  });

  it('lifts a page alike whether the view pans afterwards or not', () => {
    for (const [w, h] of sizes) {
      for (const distance of [0.1, 0.4, 0.8]) {
        const [leaf, stop] = (['leaf', 'stop'] as const).map((kind) => {
          const pose = spreadFollowing(kind, w, h, distance, 0.5, 0.4, false);
          return spreadPose(kind, false, pose.progress, pose.grabY, w, h);
        });
        expect(stop!.leaf).toBeCloseTo(leaf!.leaf, 5);
        expect(stop!.grabY).toBeCloseTo(leaf!.grabY, 5);
      }
    }
  });

  it('holds the view still while a leaf is dragged, however slanted the drag', () => {
    for (const [w, h] of [...sizes, [360, 900]] as const) {
      for (const forward of [true, false]) {
        for (const row of [0.05, 0.35, 0.65, 0.95]) {
          for (const to of [0.05, 0.35, 0.65, 0.95]) {
            const grabY = Math.max(0.05, Math.min(0.95, 0.5 + to - row));
            const dragged = spreadFollowing('leaf', w, h, 0.95, grabY, row, forward);
            const { camera } = spreadPose('leaf', forward, dragged.progress, dragged.grabY, w, h);
            const label = `${w}x${h}, forward ${forward}, from ${row} to ${to}`;
            expect(camera, label).toBe(forward ? 1 : 0);
          }
        }
      }
    }
  });

  it("moves the leaf's edge across the view as far as the finger", () => {
    for (const [w, h] of sizes) {
      for (const kind of ['leaf', 'stop'] as const) {
        for (const forward of [true, false]) {
          for (const distance of [0.05, 0.2, 0.5, 0.8, 0.95]) {
            const row = 0.5;
            const dragged = spreadFollowing(kind, w, h, distance, 0.5, row, forward);
            const pose = spreadPose(kind, forward, dragged.progress, dragged.grabY, w, h);
            const edge = edgeOf(w, h, pose.leaf, pose.grabY).sort((a, b) => a[1] - b[1]);
            const after = edge.findIndex(([, y]) => y >= row);
            const [ax, ay] = edge[after - 1]!;
            const [bx, by] = edge[after]!;
            const x = ax + ((bx - ax) * (row - ay)) / (by - ay) - pose.camera;
            expect(
              forward ? 1 - x : x,
              `${w}x${h}, ${kind}, forward ${forward}, finger ${distance}`,
            ).toBeCloseTo(distance, 1.7);
          }
        }
      }
    }
  });
});
