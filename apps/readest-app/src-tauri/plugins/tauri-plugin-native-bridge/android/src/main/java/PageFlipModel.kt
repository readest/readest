package com.readest.native_bridge

import kotlin.math.*

/*
 * Page Flip physics, the Kotlin twin of the browser `pageFlipModel.ts` and
 * the iOS `PageFlipModel.swift`.
 *
 * The motion follows the page turn of Folio (github.com/proclus381/folio):
 * a sheet that swings from the spine while its free edge rides on it as a
 * damped spring. Written from that idea, not from Folio's code.
 *
 * The profile [frame] writes for the Page Flip shaders, its projection and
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
 * backward turn is the same motion mirrored about the spine (see [frame]).
 */
internal class PageFlipModel {
    companion object {
        const val POINTS = 65
        private const val SEGMENTS = POINTS - 1
        const val RUNS = 4
        /** Floats [frame] writes: the profile, its runs, then the cast shadow. */
        const val FRAME_SIZE = POINTS * 4 + RUNS * 4 + 4
        /** Where a backward drag's finger starts: the sheet stands just short of upright, so it shows from the first move. */
        const val MIN_PRESSED_EDGE_X = 0.14
        /** Seconds a tapped turn takes to swing over. */
        private const val TAP_SECONDS = 0.72
        /** Of a tapped turn, where the hand lets go of the edge. */
        private const val TAP_LET_GO = 0.4
        /** How far a tap lifts the edge ahead of the sheet, and a held sheet bends it ahead, in radians. */
        private const val TAP_LEAD = 0.55
        private const val HELD_LEAD = 0.35
        /** Bisection steps that find the turn putting the point held under the finger. */
        private const val HELD_SOLVE_STEPS = 24
        /** A finger that takes the sheet nearer the spine than this has no grip on it: the sheet stays put. */
        private const val WEAK_GRIP_X = 0.25
        /** How far the paper beyond [CURL_FOLD] rolls up off the stack, in radians. */
        private const val TAP_CURL = 0.9
        private const val HELD_CURL = 1.1
        private const val CURL_FOLD = 0.68
        /** How fast the curl lies down while a released sheet falls, and once it lands, per second. */
        private const val CURL_RELAXATION = 7.0
        private const val LANDED_CURL_RELAXATION = 30.0
        /** Seconds a released sheet takes to fall onto a stack (critically damped). */
        private const val FALL_SECONDS = 0.14
        /** The fall aims this far past the stack, so the sheet lands with speed. */
        private const val FALL_OVERSHOOT = 0.08
        private const val VELOCITY_TIME_CONSTANT = 0.045
        /** Fastest turn a finger is tracked at, in turns per second. */
        private const val MAX_TRACKED_SPEED = 6.0
        private const val IDLE_DECAY_SECONDS = 0.09
        // The free edge: a damped spring on the bend, pushed by the swing's air drag
        // and inertia and pulled down by its weight. The stacks stop it with a bounce.
        private const val EDGE_FREQUENCY = 20.0
        private const val EDGE_DAMPING = 0.3
        private const val EDGE_INERTIA = 0.012
        private const val EDGE_AIR = 0.05
        private const val EDGE_WEIGHT = 0.12
        private const val EDGE_MAX_PUSH = 0.6
        private const val EDGE_BOUNCE = 0.3
        private const val EDGE_STEPS_PER_SECOND = 240.0
        private const val ACCELERATION_TIME_CONSTANT = 0.012
        /** Longest an edge may take to come to rest once its sheet has landed. */
        private const val MAX_REST_SECONDS = 0.4
        private const val MAX_CURVATURE = 2.15
        private const val CAMERA_DISTANCE = 4.0
        private const val MAX_PERSPECTIVE_SCALE = 1.34
        private const val MIN_SHADOW_WIDTH = 0.045
        private const val MAX_SHADOW_WIDTH = 0.28
        private const val MAX_SHADOW_STRENGTH = 0.34

        private fun smoothstep(from: Double, to: Double, value: Double): Double {
            val t = ((value - from) / (to - from)).coerceIn(0.0, 1.0)
            return t * t * (3 - 2 * t)
        }
    }

    private enum class Mode { IDLE, DRAG, TAP, FALL, DONE }
    private var mode = Mode.IDLE

    /** Physical profile: x, z, normalX, normalZ per point. */
    private val profile = FloatArray(POINTS * 4)
    private val previousX = FloatArray(POINTS)
    private val previousZ = FloatArray(POINTS)

    private var grabX = 1.0; private var weakGrip = false; private var lastTime = 0.0
    private var turn = 0.0; private var turnSpeed = 0.0; private var goal = 0.0
    private var age = 0.0; private var restingFor = 0.0; private var curl = 0.0
    private var bend = 0.0; private var bendSpeed = 0.0
    private var swing = 0.0; private var swingSpeed = 0.0; private var swingAcceleration = 0.0
    private var maxLift = 0.0; private var meanSpeed = 0.0; private var edgeVelocityX = 0.0
    private var curvature = 0.0; private var flatteningRate = 0.0

    init { reset() }

    /** Lay the sheet flat and idle. */
    fun reset() {
        mode = Mode.IDLE
        turn = 0.0; turnSpeed = 0.0; goal = 0.0; age = 0.0; restingFor = 0.0; curl = 0.0
        bend = 0.0; bendSpeed = 0.0; swing = 0.0; swingSpeed = 0.0; swingAcceleration = 0.0
        for (i in 0 until POINTS) {
            val material = i.toFloat() / SEGMENTS
            profile[i * 4] = material; profile[i * 4 + 1] = 0f; profile[i * 4 + 2] = 0f; profile[i * 4 + 3] = 1f
            previousX[i] = material; previousZ[i] = 0f
        }
        maxLift = 0.0; meanSpeed = 0.0; edgeVelocityX = 0.0; curvature = 0.0; flatteningRate = 0.0
    }

    /** A finger takes the sheet at [x] (page widths from the spine); time in seconds. */
    @Suppress("UNUSED_PARAMETER")
    fun beginDrag(x: Double, y: Double, time: Double) {
        reset()
        mode = Mode.DRAG
        grabX = x; weakGrip = x < WEAK_GRIP_X; lastTime = time
        hold(x, 0.0)
    }

    /** The finger moves to [x]. The sheet swings so the point it holds stays under the finger. */
    @Suppress("UNUSED_PARAMETER")
    fun moveDrag(x: Double, y: Double, time: Double) {
        if (mode != Mode.DRAG) return
        val dt = max(0.001, time - lastTime)
        val before = turn
        hold(x, dt)
        val speed = ((turn - before) / dt).coerceIn(-MAX_TRACKED_SPEED, MAX_TRACKED_SPEED)
        turnSpeed += (speed - turnSpeed) * (1 - exp(-dt / VELOCITY_TIME_CONSTANT))
        lastTime = time
    }

    /** End a drag with the caller's outcome: the sheet falls on with its speed. A tap, or a drag with no grip, plays the whole turn. */
    fun release(commit: Boolean, time: Double) {
        if (mode != Mode.DRAG || weakGrip) {
            reset()
            if (commit) mode = Mode.TAP
            return
        }
        turnSpeed *= exp(-max(0.0, time - lastTime) / IDLE_DECAY_SECONDS)
        mode = Mode.FALL
        goal = if (commit) 1.0 else 0.0
        swing = PI * turn; swingSpeed = PI * turnSpeed
        bendSpeed = HELD_LEAD * PI * cos(swing) * turnSpeed
    }

    /** Advance a released sheet by [deltaTime] seconds; returns true while still moving. */
    fun advance(deltaTime: Double): Boolean {
        var remaining = deltaTime.coerceIn(0.0, 0.25)
        // A frame cut into whole steps can leave a rounding residue: stepping it would divide by almost nothing.
        while (remaining > 1e-9 && moving()) {
            val step = min(1 / 60.0, remaining)
            step(step); remaining -= step
        }
        return moving()
    }

    private fun moving() = mode == Mode.TAP || mode == Mode.FALL

    private fun hold(x: Double, dt: Double) {
        if (weakGrip) return
        val rigid = acos((x / grabX).coerceIn(-1.0, 1.0)) / PI
        bend = HELD_LEAD * sin(PI * rigid)
        curl = HELD_CURL * smoothstep(0.0, 0.3, grabX - x) * (0.35 + 0.65 * sin(PI * rigid))
        turn = rigid
        // Held inside its edge, the sheet swings less than a rigid one would, so
        // the point held stays under the finger on screen while the paper beyond
        // it lifts. Held by the very edge (a backward drag, which callers start
        // past upright so it shows from the first move), it swings rigidly.
        if (grabX < 1) {
            var low = 0.0; var high = 1.0
            repeat(HELD_SOLVE_STEPS) {
                turn = (low + high) / 2
                if (heldScreenX() > x) low = turn else high = turn
            }
        }
        build(dt)
    }

    /** Where the point held lies on screen, for the current turn, bend and curl. */
    private fun heldScreenX(): Double {
        val swing = PI * turn
        val away = 1 - 2 * smoothstep(0.42, 0.58, turn)
        val held = (grabX * SEGMENTS).roundToInt()
        var x = 0.0; var z = 0.0
        for (segment in 0 until held) {
            val s = (segment + 0.5) / SEGMENTS
            val roll = max(0.0, (s - CURL_FOLD) / (1 - CURL_FOLD))
            val angle = (swing + bend * s * s + away * curl * roll).coerceIn(0.0, PI)
            x += cos(angle) / SEGMENTS; z += sin(angle) / SEGMENTS
        }
        val scale = min(MAX_PERSPECTIVE_SCALE, CAMERA_DISTANCE / (CAMERA_DISTANCE - z))
        return 0.5 + (x - 0.5) * scale
    }

    private fun step(dt: Double) {
        var held: Double? = null
        val landed: Boolean
        if (mode == Mode.TAP) {
            age += dt
            val tau = min(1.0, age / TAP_SECONDS)
            turn = 0.5 - 0.5 * cos(PI * tau)
            curl = TAP_CURL * sin(PI * min(1.0, tau / 0.66)).pow(0.8) * (1 - tau).pow(0.7)
            // The hand lifts the corner, so the edge leads; then the sheet falls and the edge trails.
            if (tau < TAP_LET_GO) held = TAP_LEAD * sin(2 * PI * tau) * (1 - 0.35 * tau)
            landed = tau >= 1
        } else {
            fall(dt)
            landed = turn == goal
            curl *= exp(-dt * (if (landed) LANDED_CURL_RELAXATION else CURL_RELAXATION))
        }
        flex(dt, held)
        if (landed) {
            restingFor += dt
            val resting = abs(bend) < 0.01 && abs(bendSpeed) < 0.3 && curl < 0.02
            if (resting || restingFor > MAX_REST_SECONDS) { mode = Mode.DONE; bend = 0.0; curl = 0.0 }
        }
        build(dt)
    }

    /** A critically damped fall (Game Programming Gems 4, 1.10) aimed past the goal's stack, which stops it dead. */
    private fun fall(dt: Double) {
        val target = goal + if (goal > 0) FALL_OVERSHOOT else -FALL_OVERSHOOT
        val omega = 2 / FALL_SECONDS
        val x = omega * dt
        val decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
        val change = turn - target
        val pull = (turnSpeed + omega * change) * dt
        turn = (target + (change + pull) * decay).coerceIn(0.0, 1.0)
        turnSpeed = (turnSpeed - omega * pull) * decay
        if (turn == 0.0 || turn == 1.0) turnSpeed = 0.0
    }

    /** Move the free edge: set by the hand while [held], else a spring riding on the swing. */
    private fun flex(dt: Double, held: Double?) {
        val swing = PI * turn
        val swingSpeed = (swing - this.swing) / dt
        swingAcceleration += ((swingSpeed - this.swingSpeed) / dt - swingAcceleration) *
            (1 - exp(-dt / ACCELERATION_TIME_CONSTANT))
        this.swing = swing; this.swingSpeed = swingSpeed
        if (held != null) { bendSpeed = (held - bend) / dt; bend = held; return }
        val push = EDGE_MAX_PUSH * tanh((EDGE_INERTIA * swingAcceleration + EDGE_AIR * swingSpeed) / EDGE_MAX_PUSH)
        val rest = -push - EDGE_WEIGHT * cos(swing)
        val stiffness = EDGE_FREQUENCY * EDGE_FREQUENCY
        val damping = 2 * EDGE_DAMPING * EDGE_FREQUENCY
        val steps = ceil(dt * EDGE_STEPS_PER_SECOND).toInt()
        val h = dt / steps
        repeat(steps) {
            bendSpeed += (stiffness * (rest - bend) - damping * bendSpeed) * h
            bend += bendSpeed * h
            if (swing + bend < 0) {
                bend = -swing
                if (bendSpeed < 0) bendSpeed *= -EDGE_BOUNCE
            } else if (swing + bend > PI) {
                bend = PI - swing
                if (bendSpeed > 0) bendSpeed *= -EDGE_BOUNCE
            }
        }
    }

    private fun build(dt: Double) {
        val swing = PI * turn
        // The roll turns over as the sheet passes upright: always away from the stack beneath.
        val away = 1 - 2 * smoothstep(0.42, 0.58, turn)
        for (i in 0 until POINTS) { previousX[i] = profile[i * 4]; previousZ[i] = profile[i * 4 + 1] }
        var x = 0.0; var z = 0.0; var lift = 0.0
        profile[0] = 0f; profile[1] = 0f
        for (segment in 0 until SEGMENTS) {
            val s = (segment + 0.5) / SEGMENTS
            val roll = max(0.0, (s - CURL_FOLD) / (1 - CURL_FOLD))
            val angle = (swing + bend * s * s + away * curl * roll).coerceIn(0.0, PI)
            x += cos(angle) / SEGMENTS; z += sin(angle) / SEGMENTS
            val o = (segment + 1) * 4
            profile[o] = if (abs(x) < 1e-10) 0f else x.toFloat()
            profile[o + 1] = if (abs(z) < 1e-10) 0f else z.toFloat()
            lift = max(lift, z)
        }
        var speedSum = 0.0
        for (i in 0 until POINTS) {
            val before = max(0, i - 1) * 4; val after = min(POINTS - 1, i + 1) * 4
            val tx = profile[after] - profile[before]; val tz = profile[after + 1] - profile[before + 1]
            val length = max(1e-7f, hypot(tx, tz))
            profile[i * 4 + 2] = -tz / length; profile[i * 4 + 3] = tx / length
            if (dt > 0) speedSum += hypot(profile[i * 4] - previousX[i], profile[i * 4 + 1] - previousZ[i]) / dt
        }
        val newCurvature = min(MAX_CURVATURE, abs(bend) + curl)
        flatteningRate = if (dt > 0) max(0.0, (curvature - newCurvature) / dt) else 0.0
        curvature = newCurvature
        maxLift = lift
        meanSpeed = if (dt > 0) speedSum / POINTS else 0.0
        edgeVelocityX = if (dt > 0) (profile[SEGMENTS * 4] - previousX[SEGMENTS]) / dt else 0.0
    }

    /**
     * Project the profile onto the screen page (spine at x = 0): projected x
     * and depth per point, up to four screen-monotonic runs, and the cast
     * shadow (roll x, width, strength). A [backward] turn mirrors the sheet
     * about the spine, so it arrives over the page instead of leaving it.
     * Returns whether any of the sheet or its shadow lies on the page.
     */
    fun frame(out: FloatArray, backward: Boolean): Boolean {
        val camera = 0.5
        val side = if (backward) -1f else 1f
        var maxX = Double.NEGATIVE_INFINITY
        for (i in 0 until POINTS) {
            val depth = profile[i * 4 + 1].toDouble()
            val scale = min(MAX_PERSPECTIVE_SCALE, CAMERA_DISTANCE / max(0.001, CAMERA_DISTANCE - max(0.0, depth)))
            val projected = camera + (side * profile[i * 4] - camera) * scale
            out[i * 4] = projected.toFloat(); out[i * 4 + 1] = profile[i * 4 + 1]
            out[i * 4 + 2] = side * profile[i * 4 + 2]; out[i * 4 + 3] = profile[i * 4 + 3]
            maxX = max(maxX, projected)
        }
        val runs = POINTS * 4
        for (i in 0 until RUNS * 4) out[runs + i] = 0f
        var count = 0; var start = 0; var direction = 0
        for (segment in 0 until SEGMENTS) {
            val delta = out[(segment + 1) * 4] - out[segment * 4]
            if (abs(delta) < 0.000001f) continue
            val d = if (delta > 0) 1 else -1
            if (direction == 0) { direction = d; continue }
            if (d != direction && count < RUNS - 1) {
                val o = runs + count * 4
                out[o] = start.toFloat(); out[o + 1] = segment.toFloat(); out[o + 2] = direction.toFloat(); out[o + 3] = 1f
                count++; start = segment; direction = d
            }
        }
        val o = runs + count * 4
        out[o] = start.toFloat(); out[o + 1] = SEGMENTS.toFloat(); out[o + 2] = (if (direction == 0) 1 else direction).toFloat(); out[o + 3] = 1f

        val shadow = runs + RUNS * 4
        val curl = (curvature / MAX_CURVATURE).coerceIn(0.0, 1.0)
        val flattening = 1 - exp(-max(0.0, flatteningRate) / 8)
        val outwardPush = 1 - exp(-max(0.0, edgeVelocityX) / 1.8)
        val leftwardSpeed = max(0.0, -edgeVelocityX)
        // The shadow fades while the free edge is off the page.
        val edge = side * profile[SEGMENTS * 4].toDouble()
        val presence = ((edge + 0.035) / 0.135).coerceIn(0.0, 1.0).let { it * it * (3 - 2 * it) }
        val compression = curl * flattening * (0.62 + outwardPush * 0.38)
        val strength = if (mode == Mode.IDLE || mode == Mode.DONE) 0.0 else
            ((0.018 + maxLift * 0.28 + meanSpeed * 0.011 + compression * 0.12) * presence / (1 + leftwardSpeed * 0.14))
                .coerceIn(0.0, MAX_SHADOW_STRENGTH)
        out[shadow] = maxX.toFloat()
        out[shadow + 1] = (MIN_SHADOW_WIDTH + maxLift * 0.12 + curl * 0.035 + compression * 0.045)
            .coerceIn(MIN_SHADOW_WIDTH, MAX_SHADOW_WIDTH).toFloat()
        out[shadow + 2] = if (strength < 0.0005) 0f else strength.toFloat()
        out[shadow + 3] = 0f
        return maxX > 0 || out[shadow + 2] > 0f
    }
}
