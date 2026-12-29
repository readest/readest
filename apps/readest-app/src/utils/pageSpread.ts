import type { Renderer } from '@/types/view';
import { curlFollowing } from './pageCurlMesh';

/**
 * The two-sided Page Curl in one-page mode (readest#10040). The pages of a
 * chapter pair up into spreads, and the view shows one page of a spread at a
 * time: it pans to the other one, and the next spread comes with a leaf that
 * has a page printed on each side.
 *
 * `pan` moves the view across a spread. `leaf` turns to the page on the back
 * of the leaf, which lands beside the view, and then pans to it. `stop` turns
 * a leaf onto the page in view, or off it, where a chapter ends on the first
 * page of a spread.
 */
export type SpreadTurnKind = 'pan' | 'leaf' | 'stop';

export interface SpreadTurn {
  kind: SpreadTurnKind;
  /**
   * The page a `leaf` uncovers, beside the one it turns to. Null where the
   * chapter has none there, which leaves blank paper.
   */
  facing: string | null;
}

/** 0 for the first page of a spread, 1 for the second, null for a page without a name. */
const sideOf = (renderer: Renderer, delta: number): 0 | 1 | null => {
  const key = renderer.getPageTurnKey?.(delta);
  if (!key) return null;
  // The page after the book's last one follows it like any other.
  if (key === 'end') return sideOf(renderer, delta - 1) === 0 ? 1 : 0;
  return Number(key.split(':')[1]) % 2 === 0 ? 0 : 1;
};

/** How the page in view turns to the next or the previous one, or null if it cannot be told. */
export const getSpreadTurn = (renderer: Renderer, forward: boolean): SpreadTurn | null => {
  const step = forward ? 1 : -1;
  const from = sideOf(renderer, 0);
  const to = sideOf(renderer, step);
  if (from === null || to === null) return null;
  if (from === to) return { kind: 'stop', facing: null };
  if (from === (forward ? 0 : 1)) return { kind: 'pan', facing: null };
  // A chapter starts a new spread, so the page after its last one faces nothing.
  const faces = sideOf(renderer, step * 2) === from;
  return { kind: 'leaf', facing: faces ? renderer.getPageTurnKey!(step * 2) : null };
};

// The leaf's edge leaves the view halfway through the turn, and the trailing
// corner of a tilted one a little later.
const PAN_START = 0.6;

// A leaf turned onto or off the page in view starts or ends just out of it.
// Its tilt is kept small, and its start allows for the corner that leads. A
// leaf dragged back is tilted as little.
const STOP_GRAB = [0.5, 0.7] as const;
const stopStart = (width: number, height: number) => 0.5 - (0.04 * height) / width;
const stopGrab = (grabY: number) => Math.max(STOP_GRAB[0], Math.min(STOP_GRAB[1], grabY));

/**
 * Where a turn has got to: how far the `leaf` has turned across the spread (0
 * lies on the second page, 1 on the first one), its tilt, and which page the
 * `camera` is over (0 the first, 1 the second). The view stays put until the
 * leaf's edge has left it, then pans after the leaf, slower at first to show
 * the page underneath.
 */
export const spreadPose = (
  kind: SpreadTurnKind,
  forward: boolean,
  progress: number,
  grabY: number,
  width: number,
  height: number,
) => {
  if (kind === 'pan') return { leaf: 0, camera: forward ? progress : 1 - progress, grabY };
  const turned = forward ? progress : 1 - progress;
  if (kind === 'stop') {
    const start = stopStart(width, height);
    return { leaf: start + (1 - start) * turned, camera: 0, grabY: stopGrab(grabY) };
  }
  const panned = Math.max(0, (progress - PAN_START) / (1 - PAN_START)) ** 2;
  return { leaf: turned, camera: forward ? 1 - panned : panned, grabY };
};

/** The progress of a dragged leaf whose edge has moved `distance` view widths, like the finger. */
export const spreadFollowing = (
  kind: Exclude<SpreadTurnKind, 'pan'>,
  width: number,
  height: number,
  distance: number,
  grabY: number,
  row: number,
  forward: boolean,
) => {
  const follow = (moved: number, y: number) =>
    curlFollowing(width * 2, height, moved, y, row, forward, 2);
  // Tilted more, a leaf coming back would trail so far that the view pans under the finger.
  if (kind === 'leaf') return follow(distance / 2, forward ? grabY : stopGrab(grabY));
  // The leaf comes in straight and tilts over the first half page.
  const y = 0.6 + (stopGrab(grabY) - 0.6) * (forward ? Math.min(1, distance * 2) : 1);
  const pose = follow(forward ? (1 + distance) / 2 : distance / 2, y);
  const start = stopStart(width, height);
  const progress = (forward ? pose.progress - start : pose.progress) / (1 - start);
  return { progress: Math.max(0, Math.min(1, progress)), grabY: pose.grabY };
};
