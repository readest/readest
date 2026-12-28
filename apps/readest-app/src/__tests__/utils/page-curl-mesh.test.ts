// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildPageCurlMesh, curlFollowing } from '@/utils/pageCurlMesh';

describe('paper curl mesh', () => {
  it('bends the upper corner at the reference fold instead of delaying it on tall screens', () => {
    const mesh = buildPageCurlMesh(400, 800, 0.25, 0.5, false, 1);
    const liftedTop: number[] = [];
    for (let i = 0; i < mesh.length; i += 6) {
      if (mesh[i + 1] === 0 && mesh[i + 4]! > 0.001) liftedTop.push(mesh[i]! * 400);
    }
    // Reference fold centre: 400 - (400 + 0.7 * 400) * 0.25 = 230.
    // Its slope is 0.15, so it meets the upper edge at x=290. Allow one
    // hinge strip before lift becomes positive; an extra half-height bias
    // postpones this intersection to x=350 and visibly shrinks the corner.
    expect(Math.min(...liftedTop)).toBeLessThan(300);
  });

  it('preserves every source pixel without gaps or overlapping strips', () => {
    for (const [w, h] of [
      [400, 300],
      [390, 844],
      [1200, 800],
    ]) {
      for (const columns of [1, 2]) {
        for (const rtl of [false, true]) {
          for (const p of [0, 0.001, 0.25, 0.5, 0.8, 0.999]) {
            for (const y of [0.05, 0.5, 0.95]) {
              const mesh = buildPageCurlMesh(w!, h!, p, y, rtl, columns);
              expect([...mesh].every(Number.isFinite)).toBe(true);
              let area = 0;
              for (let i = 0; i < mesh.length; i += 18) {
                const ax = mesh[i]!;
                const ay = mesh[i + 1]!;
                const bx = mesh[i + 6]!;
                const by = mesh[i + 7]!;
                const cx = mesh[i + 12]!;
                const cy = mesh[i + 13]!;
                area += Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
              }
              expect(area).toBeCloseTo(1, 5);
            }
          }
        }
      }
    }
  });

  it('returns a flat, unshaded page when a turn is cancelled', () => {
    for (const rtl of [false, true]) {
      const mesh = buildPageCurlMesh(400, 300, 0, 0.95, rtl, 1);
      for (let i = 0; i < mesh.length; i += 6) {
        expect(mesh[i + 2]).toBeCloseTo(mesh[i]! * 400);
        expect(mesh[i + 3]).toBeCloseTo(mesh[i + 1]! * 300);
        expect(mesh[i + 4]).toBe(0);
        expect(mesh[i + 5]).toBe(0);
      }
    }
  });

  it('uses the same geometry mirrored for a backward / RTL turn', () => {
    const left = buildPageCurlMesh(400, 300, 0.45, 0.65, false, 1);
    const right = buildPageCurlMesh(400, 300, 0.45, 0.65, true, 1);
    expect(right.length).toBe(left.length);
    for (let i = 0; i < left.length; i += 6) {
      expect(right[i]).toBeCloseTo(1 - left[i]!);
      expect(right[i + 2]).toBeCloseTo(400 - left[i + 2]!, 3);
      expect(right[i + 3]).toBe(left[i + 3]);
      expect(right[i + 4]).toBe(left[i + 4]);
    }
  });

  describe('following a finger', () => {
    /** Where a corner of the mesh shows, in page sizes, through the camera of `pageCurl.ts`. */
    const seen = (mesh: Float32Array, w: number, h: number, i: number) => {
      const depth = 1 - (2 * mesh[i + 4]!) / (7 * w);
      return [0.5 + (mesh[i + 2]! / w - 0.5) / depth, 1 + (mesh[i + 3]! / h - 1) / depth] as const;
    };

    /** Where paper shows across the page at `row` down the screen: its free edge, or its outline on the right. */
    const shownAt = (mesh: Float32Array, w: number, h: number, row: number, outline: boolean) => {
      let shown = -Infinity;
      for (let i = 0; i < mesh.length; i += 18) {
        for (let k = 0; k < 3; k++) {
          const a = i + k * 6;
          const b = i + ((k + 1) % 3) * 6;
          if (!outline && Math.min(mesh[a]!, mesh[b]!) < 1 - 1e-6) continue;
          const [ax, ay] = seen(mesh, w, h, a);
          const [bx, by] = seen(mesh, w, h, b);
          if (ay === by || (ay - row) * (by - row) > 0) continue;
          shown = Math.max(shown, ax + ((bx - ax) * (row - ay)) / (by - ay));
        }
      }
      return shown;
    };
    const distances = [0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 0.7, 0.9];

    it('moves the free edge as far as the finger when a page turns', () => {
      for (const [w, h, columns] of [
        [390, 844, 1],
        [1180, 820, 1],
        [844, 390, 2],
        [1180, 820, 2],
      ] as const) {
        for (const row of [0.2, 0.4, 0.6]) {
          // The finger drifts up or down the page as it goes.
          for (const drift of [-0.1, 0, 0.1]) {
            for (const distance of distances) {
              const pose = curlFollowing(
                w,
                h,
                distance,
                0.5 + drift * distance,
                row,
                true,
                columns,
              );
              const mesh = buildPageCurlMesh(w, h, pose.progress, pose.grabY, false, columns);
              expect(
                1 - shownAt(mesh, w, h, row, false),
                `${w}x${h}, ${columns} column(s), row ${row}, drift ${drift}, finger ${distance}`,
              ).toBeCloseTo(distance, 2);
            }
          }
        }
      }
    });

    it('keeps the free edge at a finger that has moved far up or down the page', () => {
      for (const [w, h, columns, forward] of [
        [390, 844, 1, true],
        [1180, 820, 1, true],
        [844, 390, 2, true],
        [1180, 820, 2, true],
        [844, 390, 2, false],
        [1180, 820, 2, false],
      ] as const) {
        for (const row of [0.5, 0.6, 0.7]) {
          for (const drift of [-0.45, -0.3, 0.3]) {
            for (const distance of distances) {
              const pose = curlFollowing(w, h, distance, 0.5 + drift, row, forward, columns);
              const progress = forward ? pose.progress : 1 - pose.progress;
              const mesh = buildPageCurlMesh(w, h, progress, pose.grabY, false, columns);
              const shown = shownAt(mesh, w, h, row, false);
              // The whole edge has been lifted off this height.
              if (shown === -Infinity) continue;
              expect(
                forward ? 1 - shown : shown,
                `${w}x${h}, ${columns} column(s), forward ${forward}, row ${row}, drift ${drift}, finger ${distance}`,
              ).toBeCloseTo(distance, 1.7);
            }
          }
        }
      }
    });

    it('does not jump when the edge leaves the height of the finger', () => {
      for (const [w, h] of [
        [844, 390],
        [1180, 820],
      ] as const) {
        for (const forward of [true, false]) {
          for (const drift of [-0.9, -0.6, -0.4]) {
            let previous = curlFollowing(w, h, 0.05, 0.5 + drift, 0.95, forward, 2).progress;
            for (let distance = 0.054; distance < 1; distance += 0.004) {
              const pose = curlFollowing(w, h, distance, 0.5 + drift, 0.95, forward, 2);
              expect(
                Math.abs(pose.progress - previous),
                `${w}x${h}, forward ${forward}, drift ${drift}, finger ${distance}`,
              ).toBeLessThan(0.03);
              previous = pose.progress;
            }
          }
        }
      }
    });

    it('brings a single page back with its outline as far in as the finger has moved', () => {
      for (const [w, h] of [
        [390, 844],
        [1180, 820],
      ] as const) {
        for (const row of [0.2, 0.4, 0.6]) {
          for (const distance of [0, ...distances]) {
            const pose = curlFollowing(w, h, distance, 0.5, row, false, 1);
            const mesh = buildPageCurlMesh(w, h, 1 - pose.progress, pose.grabY, false, 1);
            const shown = shownAt(mesh, w, h, row, true);
            expect(shown, `${w}x${h}, row ${row}, finger ${distance}`).toBeCloseTo(distance, 2);
          }
        }
      }
    });

    it('brings a single page back by its outline when the finger moves far up the page', () => {
      const pose = curlFollowing(1180, 820, 0.7, 0.05, 0.93, false, 1);
      const mesh = buildPageCurlMesh(1180, 820, 1 - pose.progress, pose.grabY, false, 1);
      expect(shownAt(mesh, 1180, 820, 0.93, true)).toBeCloseTo(0.7, 2);
    });

    it("lifts the facing page's free edge with the finger when a spread turns back", () => {
      for (const distance of distances) {
        const pose = curlFollowing(1180, 820, distance, 0.5, 0.7, false, 2);
        const mesh = buildPageCurlMesh(1180, 820, 1 - pose.progress, pose.grabY, false, 2);
        expect(shownAt(mesh, 1180, 820, 0.7, false), `finger ${distance}`).toBeCloseTo(distance, 2);
      }
    });

    it('lifts the corners with the finger rather than ahead of it', () => {
      let previous = [0, 0];
      for (let distance = 0.01; distance < 0.95; distance += 0.01) {
        const pose = curlFollowing(390, 844, distance, 0.5, 0.7, true, 1);
        const mesh = buildPageCurlMesh(390, 844, pose.progress, pose.grabY, false, 1);
        const moved = [0, 1].map((v) => {
          for (let i = 0; i < mesh.length; i += 6)
            if (mesh[i] === 1 && mesh[i + 1] === v) return 1 - seen(mesh, 390, 844, i)[0];
          throw new Error('the mesh has no such corner');
        });
        moved.forEach((corner, i) => {
          const step = corner - previous[i]!;
          expect(step, `corner ${i}, finger ${distance}`).toBeGreaterThan(-0.002);
          expect(step, `corner ${i}, finger ${distance}`).toBeLessThan(0.02);
        });
        previous = moved;
      }
    });

    it('lies flat with the finger back where it started', () => {
      expect(curlFollowing(390, 844, 0, 0.5, 0.7, true, 1).progress).toBe(0);
      expect(curlFollowing(390, 844, 1, 0.5, 0.7, false, 1).progress).toBe(1);
    });
  });
});
