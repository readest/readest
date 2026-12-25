/*
 * Page Flip physics. The Android and iOS native renderers carry the same
 * model in PageFlipModel.kt/.swift.
 *
 * The motion follows the page turn of Folio (github.com/proclus381/folio):
 * a sheet that swings from the spine while its free edge rides on it as a
 * damped spring. Written from that idea, not from Folio's code.
 *
 * The profile `frame` writes for the Page Flip shaders, its projection and
 * the cast shadow are adapted from page-turn-core (rolled-page-strip.ts,
 * page-turn-worklet.ts) of react-native-natural-page-turn:
 *
 * MIT License
 *
 * Copyright (c) 2026 yum
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

export const FLIP_POINTS = 65;
const SEGMENTS = FLIP_POINTS - 1;
export const FLIP_RUNS = 4;
/** Floats `frame` writes: the profile, its runs, then the cast shadow. */
export const FLIP_FRAME_SIZE = FLIP_POINTS * 4 + FLIP_RUNS * 4 + 4;
/** Where a backward drag's finger starts: the sheet stands just short of upright, so it shows from the first move. */
export const FLIP_MIN_PRESSED_EDGE_X = 0.14;
/** Seconds a tapped turn takes to swing over. */
const TAP_SECONDS = 0.72;
/** Of a tapped turn, where the hand lets go of the edge. */
const TAP_LET_GO = 0.4;
/** How far a tap lifts the edge ahead of the sheet, and a held sheet bends it ahead, in radians. */
const TAP_LEAD = 0.55;
const HELD_LEAD = 0.35;
/** Bisection steps that find the turn putting the point held under the finger. */
const HELD_SOLVE_STEPS = 24;
/** A finger that takes the sheet nearer the spine than this has no grip on it: the sheet stays put. */
const WEAK_GRIP_X = 0.25;
/** How far the paper beyond `CURL_FOLD` rolls up off the stack, in radians. */
const TAP_CURL = 0.9;
const HELD_CURL = 1.1;
const CURL_FOLD = 0.68;
/** How fast the curl lies down while a released sheet falls, and once it lands, per second. */
const CURL_RELAXATION = 7;
const LANDED_CURL_RELAXATION = 30;
/** Seconds a released sheet takes to fall onto a stack (critically damped). */
const FALL_SECONDS = 0.14;
/** The fall aims this far past the stack, so the sheet lands with speed. */
const FALL_OVERSHOOT = 0.08;
const VELOCITY_TIME_CONSTANT = 0.045;
/** Fastest turn a finger is tracked at, in turns per second. */
const MAX_TRACKED_SPEED = 6;
const IDLE_DECAY_SECONDS = 0.09;
// The free edge: a damped spring on the bend, pushed by the swing's air drag
// and inertia and pulled down by its weight. The stacks stop it with a bounce.
const EDGE_FREQUENCY = 20;
const EDGE_DAMPING = 0.3;
const EDGE_INERTIA = 0.012;
const EDGE_AIR = 0.05;
const EDGE_WEIGHT = 0.12;
const EDGE_MAX_PUSH = 0.6;
const EDGE_BOUNCE = 0.3;
const EDGE_STEPS_PER_SECOND = 240;
const ACCELERATION_TIME_CONSTANT = 0.012;
/** Longest an edge may take to come to rest once its sheet has landed. */
const MAX_REST_SECONDS = 0.4;
const MAX_CURVATURE = 2.15;
const CAMERA_DISTANCE = 4;
const MAX_PERSPECTIVE_SCALE = 1.34;
const MIN_SHADOW_WIDTH = 0.045;
const MAX_SHADOW_WIDTH = 0.28;
const MAX_SHADOW_STRENGTH = 0.34;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const smoothstep = (from: number, to: number, value: number) => {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

type Mode = 'idle' | 'drag' | 'tap' | 'fall' | 'done';

/**
 * A paper sheet seen from the side, turning forward over a spine at its left
 * edge. Its shape is the paper's angle from the page along its length s
 * (0 at the spine, 1 at the free edge):
 *
 *   θ(s) = π·t + bend·s² + curl·roll(s), held between the stacks at 0 and π
 *
 * t is the turn, 0 to 1. The bend carries the free edge ahead of the sheet
 * or behind it; the curl rolls the paper beyond a fold up, away from the
 * stack beneath. A hand sets the bend while it holds the sheet; let go, the
 * bend springs, so the edge trails a fast sheet, whips over as it lands and
 * comes to rest on the stack.
 *
 * Coordinates are in page widths: x runs right, z towards the viewer. A
 * backward turn is the same motion mirrored about the spine (see `frame`).
 */
export class PageFlipModel {
  private mode: Mode = 'idle';
  /** Physical profile: x, z, normalX, normalZ per point. */
  private profile = new Float32Array(FLIP_POINTS * 4);
  private previousX = new Float32Array(FLIP_POINTS);
  private previousZ = new Float32Array(FLIP_POINTS);

  private grabX = 1;
  private weakGrip = false;
  private lastTime = 0;
  private turn = 0;
  private turnSpeed = 0;
  private goal = 0;
  private age = 0;
  private restingFor = 0;
  private curl = 0;
  private bend = 0;
  private bendSpeed = 0;
  private swing = 0;
  private swingSpeed = 0;
  private swingAcceleration = 0;
  private maxLift = 0;
  private meanSpeed = 0;
  private edgeVelocityX = 0;
  private curvature = 0;
  private flatteningRate = 0;

  constructor() {
    this.reset();
  }

  /** Lay the sheet flat and idle. */
  reset() {
    this.mode = 'idle';
    this.turn = 0;
    this.turnSpeed = 0;
    this.goal = 0;
    this.age = 0;
    this.restingFor = 0;
    this.curl = 0;
    this.bend = 0;
    this.bendSpeed = 0;
    this.swing = 0;
    this.swingSpeed = 0;
    this.swingAcceleration = 0;
    for (let i = 0; i < FLIP_POINTS; i++) {
      const material = i / SEGMENTS;
      this.profile.set([material, 0, 0, 1], i * 4);
      this.previousX[i] = material;
      this.previousZ[i] = 0;
    }
    this.maxLift = 0;
    this.meanSpeed = 0;
    this.edgeVelocityX = 0;
    this.curvature = 0;
    this.flatteningRate = 0;
  }

  /** A finger takes the sheet at `x` (page widths from the spine); time in seconds. */
  beginDrag(x: number, _y: number, time: number) {
    this.reset();
    this.mode = 'drag';
    this.grabX = x;
    this.weakGrip = x < WEAK_GRIP_X;
    this.lastTime = time;
    this.hold(x, 0);
  }

  /** The finger moves to `x`. The sheet swings so the point it holds stays under the finger. */
  moveDrag(x: number, _y: number, time: number) {
    if (this.mode !== 'drag') return;
    const dt = Math.max(0.001, time - this.lastTime);
    const before = this.turn;
    this.hold(x, dt);
    const speed = clamp((this.turn - before) / dt, -MAX_TRACKED_SPEED, MAX_TRACKED_SPEED);
    this.turnSpeed += (speed - this.turnSpeed) * (1 - Math.exp(-dt / VELOCITY_TIME_CONSTANT));
    this.lastTime = time;
  }

  /** End a drag with the caller's outcome: the sheet falls on with its speed. A tap, or a drag with no grip, plays the whole turn. */
  release(commit: boolean, time: number) {
    if (this.mode !== 'drag' || this.weakGrip) {
      this.reset();
      if (commit) this.mode = 'tap';
      return;
    }
    this.turnSpeed *= Math.exp(-Math.max(0, time - this.lastTime) / IDLE_DECAY_SECONDS);
    this.mode = 'fall';
    this.goal = commit ? 1 : 0;
    this.swing = Math.PI * this.turn;
    this.swingSpeed = Math.PI * this.turnSpeed;
    this.bendSpeed = HELD_LEAD * Math.PI * Math.cos(this.swing) * this.turnSpeed;
  }

  /** Advance a released sheet by `deltaTime` seconds; returns true while still moving. */
  advance(deltaTime: number) {
    let remaining = clamp(deltaTime, 0, 0.25);
    // A frame cut into whole steps can leave a rounding residue: stepping it would divide by almost nothing.
    while (remaining > 1e-9 && this.moving()) {
      const step = Math.min(1 / 60, remaining);
      this.step(step);
      remaining -= step;
    }
    return this.moving();
  }

  private moving() {
    return this.mode === 'tap' || this.mode === 'fall';
  }

  private hold(x: number, dt: number) {
    if (this.weakGrip) return;
    const rigid = Math.acos(clamp(x / this.grabX, -1, 1)) / Math.PI;
    this.bend = HELD_LEAD * Math.sin(Math.PI * rigid);
    this.curl =
      HELD_CURL * smoothstep(0, 0.3, this.grabX - x) * (0.35 + 0.65 * Math.sin(Math.PI * rigid));
    this.turn = rigid;
    // Held inside its edge, the sheet swings less than a rigid one would, so
    // the point held stays under the finger on screen while the paper beyond
    // it lifts. Held by the very edge (a backward drag, which callers start
    // past upright so it shows from the first move), it swings rigidly.
    if (this.grabX < 1) {
      let low = 0;
      let high = 1;
      for (let i = 0; i < HELD_SOLVE_STEPS; i++) {
        this.turn = (low + high) / 2;
        if (this.heldScreenX() > x) low = this.turn;
        else high = this.turn;
      }
    }
    this.build(dt);
  }

  /** Where the point held lies on screen, for the current turn, bend and curl. */
  private heldScreenX() {
    const swing = Math.PI * this.turn;
    const away = 1 - 2 * smoothstep(0.42, 0.58, this.turn);
    const held = Math.round(this.grabX * SEGMENTS);
    let x = 0;
    let z = 0;
    for (let segment = 0; segment < held; segment++) {
      const s = (segment + 0.5) / SEGMENTS;
      const roll = Math.max(0, (s - CURL_FOLD) / (1 - CURL_FOLD));
      const angle = clamp(swing + this.bend * s * s + away * this.curl * roll, 0, Math.PI);
      x += Math.cos(angle) / SEGMENTS;
      z += Math.sin(angle) / SEGMENTS;
    }
    const scale = Math.min(MAX_PERSPECTIVE_SCALE, CAMERA_DISTANCE / (CAMERA_DISTANCE - z));
    return 0.5 + (x - 0.5) * scale;
  }

  private step(dt: number) {
    let held: number | null = null;
    let landed: boolean;
    if (this.mode === 'tap') {
      this.age += dt;
      const tau = Math.min(1, this.age / TAP_SECONDS);
      this.turn = 0.5 - 0.5 * Math.cos(Math.PI * tau);
      this.curl = TAP_CURL * Math.sin(Math.PI * Math.min(1, tau / 0.66)) ** 0.8 * (1 - tau) ** 0.7;
      // The hand lifts the corner, so the edge leads; then the sheet falls and the edge trails.
      if (tau < TAP_LET_GO) held = TAP_LEAD * Math.sin(2 * Math.PI * tau) * (1 - 0.35 * tau);
      landed = tau >= 1;
    } else {
      this.fall(dt);
      landed = this.turn === this.goal;
      this.curl *= Math.exp(-dt * (landed ? LANDED_CURL_RELAXATION : CURL_RELAXATION));
    }
    this.flex(dt, held);
    if (landed) {
      this.restingFor += dt;
      const resting =
        Math.abs(this.bend) < 0.01 && Math.abs(this.bendSpeed) < 0.3 && this.curl < 0.02;
      if (resting || this.restingFor > MAX_REST_SECONDS) {
        this.mode = 'done';
        this.bend = 0;
        this.curl = 0;
      }
    }
    this.build(dt);
  }

  /** A critically damped fall (Game Programming Gems 4, 1.10) aimed past the goal's stack, which stops it dead. */
  private fall(dt: number) {
    const target = this.goal + (this.goal > 0 ? FALL_OVERSHOOT : -FALL_OVERSHOOT);
    const omega = 2 / FALL_SECONDS;
    const x = omega * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = this.turn - target;
    const pull = (this.turnSpeed + omega * change) * dt;
    this.turn = clamp(target + (change + pull) * decay, 0, 1);
    this.turnSpeed = (this.turnSpeed - omega * pull) * decay;
    if (this.turn === 0 || this.turn === 1) this.turnSpeed = 0;
  }

  /** Move the free edge: set by the hand while `held`, else a spring riding on the swing. */
  private flex(dt: number, held: number | null) {
    const swing = Math.PI * this.turn;
    const swingSpeed = (swing - this.swing) / dt;
    this.swingAcceleration +=
      ((swingSpeed - this.swingSpeed) / dt - this.swingAcceleration) *
      (1 - Math.exp(-dt / ACCELERATION_TIME_CONSTANT));
    this.swing = swing;
    this.swingSpeed = swingSpeed;
    if (held !== null) {
      this.bendSpeed = (held - this.bend) / dt;
      this.bend = held;
      return;
    }
    const push =
      EDGE_MAX_PUSH *
      Math.tanh((EDGE_INERTIA * this.swingAcceleration + EDGE_AIR * swingSpeed) / EDGE_MAX_PUSH);
    const rest = -push - EDGE_WEIGHT * Math.cos(swing);
    const stiffness = EDGE_FREQUENCY * EDGE_FREQUENCY;
    const damping = 2 * EDGE_DAMPING * EDGE_FREQUENCY;
    const steps = Math.ceil(dt * EDGE_STEPS_PER_SECOND);
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.bendSpeed += (stiffness * (rest - this.bend) - damping * this.bendSpeed) * h;
      this.bend += this.bendSpeed * h;
      if (swing + this.bend < 0) {
        this.bend = -swing;
        if (this.bendSpeed < 0) this.bendSpeed *= -EDGE_BOUNCE;
      } else if (swing + this.bend > Math.PI) {
        this.bend = Math.PI - swing;
        if (this.bendSpeed > 0) this.bendSpeed *= -EDGE_BOUNCE;
      }
    }
  }

  private build(dt: number) {
    const profile = this.profile;
    const swing = Math.PI * this.turn;
    // The roll turns over as the sheet passes upright: always away from the stack beneath.
    const away = 1 - 2 * smoothstep(0.42, 0.58, this.turn);
    for (let i = 0; i < FLIP_POINTS; i++) {
      this.previousX[i] = profile[i * 4]!;
      this.previousZ[i] = profile[i * 4 + 1]!;
    }
    let x = 0;
    let z = 0;
    let lift = 0;
    profile[0] = 0;
    profile[1] = 0;
    for (let segment = 0; segment < SEGMENTS; segment++) {
      const s = (segment + 0.5) / SEGMENTS;
      const roll = Math.max(0, (s - CURL_FOLD) / (1 - CURL_FOLD));
      const angle = clamp(swing + this.bend * s * s + away * this.curl * roll, 0, Math.PI);
      x += Math.cos(angle) / SEGMENTS;
      z += Math.sin(angle) / SEGMENTS;
      const o = (segment + 1) * 4;
      profile[o] = Math.abs(x) < 1e-10 ? 0 : x;
      profile[o + 1] = Math.abs(z) < 1e-10 ? 0 : z;
      lift = Math.max(lift, z);
    }
    let speedSum = 0;
    for (let i = 0; i < FLIP_POINTS; i++) {
      const before = Math.max(0, i - 1) * 4;
      const after = Math.min(FLIP_POINTS - 1, i + 1) * 4;
      const tx = profile[after]! - profile[before]!;
      const tz = profile[after + 1]! - profile[before + 1]!;
      const length = Math.max(1e-7, Math.hypot(tx, tz));
      profile[i * 4 + 2] = -tz / length;
      profile[i * 4 + 3] = tx / length;
      if (dt > 0)
        speedSum +=
          Math.hypot(
            profile[i * 4]! - this.previousX[i]!,
            profile[i * 4 + 1]! - this.previousZ[i]!,
          ) / dt;
    }
    const curvature = Math.min(MAX_CURVATURE, Math.abs(this.bend) + this.curl);
    this.flatteningRate = dt > 0 ? Math.max(0, (this.curvature - curvature) / dt) : 0;
    this.curvature = curvature;
    this.maxLift = lift;
    this.meanSpeed = dt > 0 ? speedSum / FLIP_POINTS : 0;
    this.edgeVelocityX = dt > 0 ? (profile[SEGMENTS * 4]! - this.previousX[SEGMENTS]!) / dt : 0;
  }

  /**
   * Project the profile onto the screen page (spine at x = 0): projected x
   * and depth per point, up to four screen-monotonic runs, and the cast
   * shadow (roll x, width, strength). A `backward` turn mirrors the sheet
   * about the spine, so it arrives over the page instead of leaving it.
   * Returns whether any of the sheet or its shadow lies on the page.
   */
  frame(out: Float32Array, backward: boolean) {
    const profile = this.profile;
    const camera = 0.5;
    const side = backward ? -1 : 1;
    let maxX = -Infinity;
    for (let i = 0; i < FLIP_POINTS; i++) {
      const depth = profile[i * 4 + 1]!;
      const scale = Math.min(
        MAX_PERSPECTIVE_SCALE,
        CAMERA_DISTANCE / Math.max(0.001, CAMERA_DISTANCE - Math.max(0, depth)),
      );
      const projected = camera + (side * profile[i * 4]! - camera) * scale;
      out[i * 4] = projected;
      out[i * 4 + 1] = depth;
      out[i * 4 + 2] = side * profile[i * 4 + 2]!;
      out[i * 4 + 3] = profile[i * 4 + 3]!;
      maxX = Math.max(maxX, projected);
    }
    const runs = FLIP_POINTS * 4;
    out.fill(0, runs, runs + FLIP_RUNS * 4);
    let count = 0;
    let start = 0;
    let direction = 0;
    for (let segment = 0; segment < SEGMENTS; segment++) {
      const delta = out[(segment + 1) * 4]! - out[segment * 4]!;
      if (Math.abs(delta) < 0.000001) continue;
      const d = delta > 0 ? 1 : -1;
      if (direction === 0) {
        direction = d;
        continue;
      }
      if (d !== direction && count < FLIP_RUNS - 1) {
        out.set([start, segment, direction, 1], runs + count * 4);
        count++;
        start = segment;
        direction = d;
      }
    }
    out.set([start, SEGMENTS, direction === 0 ? 1 : direction, 1], runs + count * 4);

    const shadow = runs + FLIP_RUNS * 4;
    const curl = clamp(this.curvature / MAX_CURVATURE, 0, 1);
    const flattening = 1 - Math.exp(-Math.max(0, this.flatteningRate) / 8);
    const outwardPush = 1 - Math.exp(-Math.max(0, this.edgeVelocityX) / 1.8);
    const leftwardSpeed = Math.max(0, -this.edgeVelocityX);
    // The shadow fades while the free edge is off the page.
    const edge = side * profile[SEGMENTS * 4]!;
    const reach = clamp((edge + 0.035) / 0.135, 0, 1);
    const presence = reach * reach * (3 - 2 * reach);
    const compression = curl * flattening * (0.62 + outwardPush * 0.38);
    const strength =
      this.mode === 'idle' || this.mode === 'done'
        ? 0
        : clamp(
            ((0.018 + this.maxLift * 0.28 + this.meanSpeed * 0.011 + compression * 0.12) *
              presence) /
              (1 + leftwardSpeed * 0.14),
            0,
            MAX_SHADOW_STRENGTH,
          );
    out[shadow] = maxX;
    out[shadow + 1] = clamp(
      MIN_SHADOW_WIDTH + this.maxLift * 0.12 + curl * 0.035 + compression * 0.045,
      MIN_SHADOW_WIDTH,
      MAX_SHADOW_WIDTH,
    );
    out[shadow + 2] = strength < 0.0005 ? 0 : strength;
    out[shadow + 3] = 0;
    return maxX > 0 || out[shadow + 2]! > 0;
  }
}
