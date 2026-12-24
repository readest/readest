import Foundation

/*
 * Page Flip physics, the Swift twin of the Android `PageFlipModel.kt` and the
 * browser `pageFlipModel.ts`.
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

private func clamp(_ value: Double, _ low: Double, _ high: Double) -> Double {
  min(high, max(low, value))
}

private func smoothstep(_ from: Double, _ to: Double, _ value: Double) -> Double {
  let t = clamp((value - from) / (to - from), 0, 1)
  return t * t * (3 - 2 * t)
}

/// A paper sheet seen from the side, turning forward over a spine at its left
/// edge. Its shape is the paper's angle from the page along its length s
/// (0 at the spine, 1 at the free edge):
///
///   θ(s) = π·t + bend·s² + curl·roll(s), held between the stacks at 0 and π
///
/// t is the turn, 0 to 1. The bend carries the free edge ahead of the sheet
/// or behind it; the curl rolls the paper beyond a fold up, away from the
/// stack beneath. A hand sets the bend while it holds the sheet; let go, the
/// bend springs, so the edge trails a fast sheet, whips over as it lands and
/// comes to rest on the stack.
///
/// Coordinates are in page widths: x runs right, z towards the viewer. A
/// backward turn is the same motion mirrored about the spine (see `frame`).
final class PageFlipModel {
  static let points = 65
  private static let segments = points - 1
  static let runs = 4
  /// Floats `frame` writes: the profile, its runs, then the cast shadow.
  static let frameSize = points * 4 + runs * 4 + 4
  /// Where a backward drag's finger starts: the sheet stands just short of upright, so it
  /// shows from the first move.
  static let minPressedEdgeX = 0.14
  /// Seconds a tapped turn takes to swing over.
  private static let tapSeconds = 0.72
  /// Of a tapped turn, where the hand lets go of the edge.
  private static let tapLetGo = 0.4
  /// How far a tap lifts the edge ahead of the sheet, and a held sheet bends it ahead, in radians.
  private static let tapLead = 0.55
  private static let heldLead = 0.35
  /// Bisection steps that find the turn putting the point held under the finger.
  private static let heldSolveSteps = 24
  /// A finger that takes the sheet nearer the spine than this has no grip on it: the sheet stays
  /// put.
  private static let weakGripX = 0.25
  /// How far the paper beyond `curlFold` rolls up off the stack, in radians.
  private static let tapCurl = 0.9
  private static let heldCurl = 1.1
  private static let curlFold = 0.68
  /// How fast the curl lies down while a released sheet falls, and once it lands, per second.
  private static let curlRelaxation = 7.0
  private static let landedCurlRelaxation = 30.0
  /// Seconds a released sheet takes to fall onto a stack (critically damped).
  private static let fallSeconds = 0.14
  /// The fall aims this far past the stack, so the sheet lands with speed.
  private static let fallOvershoot = 0.08
  private static let velocityTimeConstant = 0.045
  /// Fastest turn a finger is tracked at, in turns per second.
  private static let maxTrackedSpeed = 6.0
  private static let idleDecaySeconds = 0.09
  // The free edge: a damped spring on the bend, pushed by the swing's air drag
  // and inertia and pulled down by its weight. The stacks stop it with a bounce.
  private static let edgeFrequency = 20.0
  private static let edgeDamping = 0.3
  private static let edgeInertia = 0.012
  private static let edgeAir = 0.05
  private static let edgeWeight = 0.12
  private static let edgeMaxPush = 0.6
  private static let edgeBounce = 0.3
  private static let edgeStepsPerSecond = 240.0
  private static let accelerationTimeConstant = 0.012
  /// Longest an edge may take to come to rest once its sheet has landed.
  private static let maxRestSeconds = 0.4
  private static let maxCurvature = 2.15
  private static let cameraDistance = 4.0
  private static let maxPerspectiveScale = 1.34
  private static let minShadowWidth = 0.045
  private static let maxShadowWidth = 0.28
  private static let maxShadowStrength = 0.34

  private enum Mode { case idle, drag, tap, fall, done }
  private var mode = Mode.idle

  /// Physical profile: x, z, normalX, normalZ per point.
  private var profile = [Float](repeating: 0, count: points * 4)
  private var previousX = [Float](repeating: 0, count: points)
  private var previousZ = [Float](repeating: 0, count: points)

  private var grabX = 1.0
  private var weakGrip = false
  private var lastTime = 0.0
  private var turn = 0.0
  private var turnSpeed = 0.0
  private var goal = 0.0
  private var age = 0.0
  private var restingFor = 0.0
  private var curl = 0.0
  private var bend = 0.0
  private var bendSpeed = 0.0
  private var swing = 0.0
  private var swingSpeed = 0.0
  private var swingAcceleration = 0.0
  private var maxLift = 0.0
  private var meanSpeed = 0.0
  private var edgeVelocityX = 0.0
  private var curvature = 0.0
  private var flatteningRate = 0.0

  init() { reset() }

  /// Lay the sheet flat and idle.
  func reset() {
    mode = .idle
    turn = 0
    turnSpeed = 0
    goal = 0
    age = 0
    restingFor = 0
    curl = 0
    bend = 0
    bendSpeed = 0
    swing = 0
    swingSpeed = 0
    swingAcceleration = 0
    for i in 0..<Self.points {
      let material = Float(i) / Float(Self.segments)
      profile[i * 4] = material
      profile[i * 4 + 1] = 0
      profile[i * 4 + 2] = 0
      profile[i * 4 + 3] = 1
      previousX[i] = material
      previousZ[i] = 0
    }
    maxLift = 0
    meanSpeed = 0
    edgeVelocityX = 0
    curvature = 0
    flatteningRate = 0
  }

  /// A finger takes the sheet at `x` (page widths from the spine); time in seconds.
  func beginDrag(_ x: Double, _ y: Double, _ time: Double) {
    reset()
    mode = .drag
    grabX = x
    weakGrip = x < Self.weakGripX
    lastTime = time
    hold(x, 0)
  }

  /// The finger moves to `x`. The sheet swings so the point it holds stays under the finger.
  func moveDrag(_ x: Double, _ y: Double, _ time: Double) {
    guard mode == .drag else { return }
    let dt = max(0.001, time - lastTime)
    let before = turn
    hold(x, dt)
    let speed = clamp((turn - before) / dt, -Self.maxTrackedSpeed, Self.maxTrackedSpeed)
    turnSpeed += (speed - turnSpeed) * (1 - exp(-dt / Self.velocityTimeConstant))
    lastTime = time
  }

  /// End a drag with the caller's outcome: the sheet falls on with its speed. A tap, or a drag
  /// with no grip, plays the whole turn.
  func release(_ commit: Bool, _ time: Double) {
    guard mode == .drag && !weakGrip else {
      reset()
      if commit { mode = .tap }
      return
    }
    turnSpeed *= exp(-max(0, time - lastTime) / Self.idleDecaySeconds)
    mode = .fall
    goal = commit ? 1 : 0
    swing = Double.pi * turn
    swingSpeed = Double.pi * turnSpeed
    bendSpeed = Self.heldLead * Double.pi * cos(swing) * turnSpeed
  }

  /// Advance a released sheet by `deltaTime` seconds; returns true while still moving.
  func advance(_ deltaTime: Double) -> Bool {
    var remaining = clamp(deltaTime, 0, 0.25)
    // A frame cut into whole steps can leave a rounding residue: stepping it would divide by
    // almost nothing.
    while remaining > 1e-9 && moving() {
      let dt = min(1.0 / 60, remaining)
      step(dt)
      remaining -= dt
    }
    return moving()
  }

  private func moving() -> Bool { mode == .tap || mode == .fall }

  private func hold(_ x: Double, _ dt: Double) {
    if weakGrip { return }
    let rigid = acos(clamp(x / grabX, -1, 1)) / Double.pi
    bend = Self.heldLead * sin(Double.pi * rigid)
    curl =
      Self.heldCurl * smoothstep(0, 0.3, grabX - x) * (0.35 + 0.65 * sin(Double.pi * rigid))
    turn = rigid
    // Held inside its edge, the sheet swings less than a rigid one would, so
    // the point held stays under the finger on screen while the paper beyond
    // it lifts. Held by the very edge (a backward drag, which callers start
    // past upright so it shows from the first move), it swings rigidly.
    if grabX < 1 {
      var low = 0.0
      var high = 1.0
      for _ in 0..<Self.heldSolveSteps {
        turn = (low + high) / 2
        if heldScreenX() > x { low = turn } else { high = turn }
      }
    }
    build(dt)
  }

  /// Where the point held lies on screen, for the current turn, bend and curl.
  private func heldScreenX() -> Double {
    let segments = Self.segments
    let swing = Double.pi * turn
    let away = 1 - 2 * smoothstep(0.42, 0.58, turn)
    let held = Int((grabX * Double(segments)).rounded())
    var x = 0.0
    var z = 0.0
    for segment in 0..<held {
      let s = (Double(segment) + 0.5) / Double(segments)
      let roll = max(0, (s - Self.curlFold) / (1 - Self.curlFold))
      let angle = clamp(swing + bend * s * s + away * curl * roll, 0, Double.pi)
      x += cos(angle) / Double(segments)
      z += sin(angle) / Double(segments)
    }
    let scale = min(Self.maxPerspectiveScale, Self.cameraDistance / (Self.cameraDistance - z))
    return 0.5 + (x - 0.5) * scale
  }

  private func step(_ dt: Double) {
    var held: Double?
    let landed: Bool
    if mode == .tap {
      age += dt
      let tau = min(1, age / Self.tapSeconds)
      turn = 0.5 - 0.5 * cos(Double.pi * tau)
      curl =
        Self.tapCurl * pow(sin(Double.pi * min(1, tau / 0.66)), 0.8) * pow(1 - tau, 0.7)
      // The hand lifts the corner, so the edge leads; then the sheet falls and the edge trails.
      if tau < Self.tapLetGo {
        held = Self.tapLead * sin(2 * Double.pi * tau) * (1 - 0.35 * tau)
      }
      landed = tau >= 1
    } else {
      fall(dt)
      landed = turn == goal
      curl *= exp(-dt * (landed ? Self.landedCurlRelaxation : Self.curlRelaxation))
    }
    flex(dt, held)
    if landed {
      restingFor += dt
      let resting = abs(bend) < 0.01 && abs(bendSpeed) < 0.3 && curl < 0.02
      if resting || restingFor > Self.maxRestSeconds {
        mode = .done
        bend = 0
        curl = 0
      }
    }
    build(dt)
  }

  /// A critically damped fall (Game Programming Gems 4, 1.10) aimed past the goal's stack,
  /// which stops it dead.
  private func fall(_ dt: Double) {
    let target = goal + (goal > 0 ? Self.fallOvershoot : -Self.fallOvershoot)
    let omega = 2 / Self.fallSeconds
    let x = omega * dt
    let decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
    let change = turn - target
    let pull = (turnSpeed + omega * change) * dt
    turn = clamp(target + (change + pull) * decay, 0, 1)
    turnSpeed = (turnSpeed - omega * pull) * decay
    if turn == 0 || turn == 1 { turnSpeed = 0 }
  }

  /// Move the free edge: set by the hand while `held`, else a spring riding on the swing.
  private func flex(_ dt: Double, _ held: Double?) {
    let swing = Double.pi * turn
    let swingSpeed = (swing - self.swing) / dt
    swingAcceleration +=
      ((swingSpeed - self.swingSpeed) / dt - swingAcceleration)
      * (1 - exp(-dt / Self.accelerationTimeConstant))
    self.swing = swing
    self.swingSpeed = swingSpeed
    if let held {
      bendSpeed = (held - bend) / dt
      bend = held
      return
    }
    let push =
      Self.edgeMaxPush
      * tanh((Self.edgeInertia * swingAcceleration + Self.edgeAir * swingSpeed) / Self.edgeMaxPush)
    let rest = -push - Self.edgeWeight * cos(swing)
    let stiffness = Self.edgeFrequency * Self.edgeFrequency
    let damping = 2 * Self.edgeDamping * Self.edgeFrequency
    let steps = Int(ceil(dt * Self.edgeStepsPerSecond))
    let h = dt / Double(steps)
    for _ in 0..<steps {
      bendSpeed += (stiffness * (rest - bend) - damping * bendSpeed) * h
      bend += bendSpeed * h
      if swing + bend < 0 {
        bend = -swing
        if bendSpeed < 0 { bendSpeed *= -Self.edgeBounce }
      } else if swing + bend > Double.pi {
        bend = Double.pi - swing
        if bendSpeed > 0 { bendSpeed *= -Self.edgeBounce }
      }
    }
  }

  private func build(_ dt: Double) {
    let segments = Self.segments
    let swing = Double.pi * turn
    // The roll turns over as the sheet passes upright: always away from the stack beneath.
    let away = 1 - 2 * smoothstep(0.42, 0.58, turn)
    for i in 0..<Self.points {
      previousX[i] = profile[i * 4]
      previousZ[i] = profile[i * 4 + 1]
    }
    var x = 0.0
    var z = 0.0
    var lift = 0.0
    profile[0] = 0
    profile[1] = 0
    for segment in 0..<segments {
      let s = (Double(segment) + 0.5) / Double(segments)
      let roll = max(0, (s - Self.curlFold) / (1 - Self.curlFold))
      let angle = clamp(swing + bend * s * s + away * curl * roll, 0, Double.pi)
      x += cos(angle) / Double(segments)
      z += sin(angle) / Double(segments)
      let o = (segment + 1) * 4
      profile[o] = abs(x) < 1e-10 ? 0 : Float(x)
      profile[o + 1] = abs(z) < 1e-10 ? 0 : Float(z)
      lift = max(lift, z)
    }
    var speedSum = 0.0
    for i in 0..<Self.points {
      let before = max(0, i - 1) * 4
      let after = min(Self.points - 1, i + 1) * 4
      let tx = profile[after] - profile[before]
      let tz = profile[after + 1] - profile[before + 1]
      let length = max(1e-7, hypot(tx, tz))
      profile[i * 4 + 2] = -tz / length
      profile[i * 4 + 3] = tx / length
      if dt > 0 {
        speedSum +=
          Double(hypot(profile[i * 4] - previousX[i], profile[i * 4 + 1] - previousZ[i])) / dt
      }
    }
    let newCurvature = min(Self.maxCurvature, abs(bend) + curl)
    flatteningRate = dt > 0 ? max(0, (curvature - newCurvature) / dt) : 0
    curvature = newCurvature
    maxLift = lift
    meanSpeed = dt > 0 ? speedSum / Double(Self.points) : 0
    edgeVelocityX = dt > 0 ? Double(profile[segments * 4] - previousX[segments]) / dt : 0
  }

  /// Project the profile onto the screen page (spine at x = 0): projected x
  /// and depth per point, up to four screen-monotonic runs, and the cast
  /// shadow (roll x, width, strength). A `backward` turn mirrors the sheet
  /// about the spine, so it arrives over the page instead of leaving it.
  /// Returns whether any of the sheet or its shadow lies on the page.
  @discardableResult
  func frame(_ out: inout [Float], _ backward: Bool) -> Bool {
    let segments = Self.segments
    let camera = 0.5
    let side: Float = backward ? -1 : 1
    var maxX = -Double.infinity
    for i in 0..<Self.points {
      let depth = Double(profile[i * 4 + 1])
      let scale = min(
        Self.maxPerspectiveScale,
        Self.cameraDistance / max(0.001, Self.cameraDistance - max(0, depth)))
      let projected = camera + (Double(side * profile[i * 4]) - camera) * scale
      out[i * 4] = Float(projected)
      out[i * 4 + 1] = profile[i * 4 + 1]
      out[i * 4 + 2] = side * profile[i * 4 + 2]
      out[i * 4 + 3] = profile[i * 4 + 3]
      maxX = max(maxX, projected)
    }
    let runs = Self.points * 4
    for i in 0..<Self.runs * 4 { out[runs + i] = 0 }
    var count = 0
    var start = 0
    var direction = 0
    for segment in 0..<segments {
      let delta = out[(segment + 1) * 4] - out[segment * 4]
      if abs(delta) < 0.000001 { continue }
      let d = delta > 0 ? 1 : -1
      if direction == 0 {
        direction = d
        continue
      }
      if d != direction && count < Self.runs - 1 {
        let o = runs + count * 4
        out[o] = Float(start)
        out[o + 1] = Float(segment)
        out[o + 2] = Float(direction)
        out[o + 3] = 1
        count += 1
        start = segment
        direction = d
      }
    }
    let o = runs + count * 4
    out[o] = Float(start)
    out[o + 1] = Float(segments)
    out[o + 2] = Float(direction == 0 ? 1 : direction)
    out[o + 3] = 1

    let shadow = runs + Self.runs * 4
    let curl = clamp(curvature / Self.maxCurvature, 0, 1)
    let flattening = 1 - exp(-max(0, flatteningRate) / 8)
    let outwardPush = 1 - exp(-max(0, edgeVelocityX) / 1.8)
    let leftwardSpeed = max(0, -edgeVelocityX)
    // The shadow fades while the free edge is off the page.
    let edge = Double(side * profile[segments * 4])
    let reach = clamp((edge + 0.035) / 0.135, 0, 1)
    let presence = reach * reach * (3 - 2 * reach)
    let compression = curl * flattening * (0.62 + outwardPush * 0.38)
    let strength =
      mode == .idle || mode == .done
      ? 0
      : clamp(
        (0.018 + maxLift * 0.28 + meanSpeed * 0.011 + compression * 0.12) * presence
          / (1 + leftwardSpeed * 0.14), 0, Self.maxShadowStrength)
    out[shadow] = Float(maxX)
    out[shadow + 1] = Float(
      clamp(
        Self.minShadowWidth + maxLift * 0.12 + curl * 0.035 + compression * 0.045,
        Self.minShadowWidth, Self.maxShadowWidth))
    out[shadow + 2] = strength < 0.0005 ? 0 : Float(strength)
    out[shadow + 3] = 0
    return maxX > 0 || out[shadow + 2] > 0
  }
}
