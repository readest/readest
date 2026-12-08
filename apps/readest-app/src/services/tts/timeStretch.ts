// Pitch-synchronous time-stretch for speech: a port of the speed change in
// Sonic (Copyright 2010 Bill Cox, Apache-2.0, https://github.com/waywardgeek/sonic),
// following Sonic.java, the version Android's ExoPlayer plays speech with.
//
// Web Audio has no pitch-preserved playback rate (`preservesPitch` exists only
// on media elements), so sentence buffers are stretched here before scheduling.
// Tempo > 1 speeds speech up (shorter output).
//
// Instead of splicing fixed frames, Sonic measures the voice's pitch period
// (AMDF, coarse on a ~4 kHz decimated copy, then refined) and works one period
// at a time. Speeding up cross-fades two periods into one; slowing down
// repeats a period the same way. Between those steps the input is copied as
// is. Up to 2x every input sample reaches the output, and above it no skip is
// longer than part of one period (under 16 ms), so a short consonant is
// thinned rather than dropped, and splices follow the voice's own cycle.

const MIN_PITCH_HZ = 65;
const MAX_PITCH_HZ = 400;
const AMDF_HZ = 4000;

export const timeStretch = (
  input: Float32Array,
  sampleRate: number,
  tempo: number,
): Float32Array => {
  const minPeriod = Math.floor(sampleRate / MAX_PITCH_HZ);
  const maxPeriod = Math.floor(sampleRate / MIN_PITCH_HZ);
  const maxRequired = 2 * maxPeriod;
  if (!(tempo > 0) || tempo === 1 || input.length < maxRequired) {
    return input.slice();
  }

  // Trailing silence lets the last periods be processed (Sonic's flush).
  const samples = new Float32Array(input.length + 2 * maxRequired);
  samples.set(input);
  const skip = Math.max(1, Math.floor(sampleRate / AMDF_HZ));
  const decimated = new Float32Array(Math.floor(maxRequired / skip));

  // Average magnitude difference between each candidate period and the next,
  // per sample; the best period has the smallest.
  let minDiff = 0;
  let maxDiff = 0;
  const amdf = (buffer: Float32Array, start: number, lo: number, hi: number) => {
    let best = 0;
    let worst = 0;
    for (let period = lo; period <= hi; period++) {
      let diff = 0;
      for (let i = 0; i < period; i++) {
        diff += Math.abs(buffer[start + i]! - buffer[start + period + i]!);
      }
      const average = diff / period;
      if (best === 0 || average < minDiff) {
        minDiff = average;
        best = period;
      }
      if (worst === 0 || average > maxDiff) {
        maxDiff = average;
        worst = period;
      }
    }
    return best;
  };

  let prevPeriod = 0;
  let prevMinDiff = 0;
  const findPeriod = (pos: number) => {
    let period: number;
    if (skip === 1) {
      period = amdf(samples, pos, minPeriod, maxPeriod);
    } else {
      for (let i = 0; i < decimated.length; i++) {
        let sum = 0;
        for (let j = 0; j < skip; j++) sum += samples[pos + i * skip + j]!;
        decimated[i] = sum / skip;
      }
      const coarse =
        skip * amdf(decimated, 0, Math.floor(minPeriod / skip), Math.floor(maxPeriod / skip));
      period = amdf(
        samples,
        pos,
        Math.max(minPeriod, coarse - 4 * skip),
        Math.min(maxPeriod, coarse + 4 * skip),
      );
    }
    // At the abrupt end of a voiced sound the new estimate can be noise; keep
    // the previous period unless this one matched well or about as well.
    const keepPrev =
      minDiff !== 0 && prevPeriod !== 0 && maxDiff <= minDiff * 3 && minDiff * 2 > prevMinDiff * 3;
    const chosen = keepPrev ? prevPeriod : period;
    prevMinDiff = minDiff;
    prevPeriod = period;
    return chosen;
  };

  // Each step rounds its lengths down, so slowing down can run a little past
  // 1/tempo; the buffer grows when it does.
  let out = new Float32Array(Math.ceil(samples.length / tempo) + maxRequired);
  let outPos = 0;
  const reserve = (length: number) => {
    if (outPos + length <= out.length) return;
    const grown = new Float32Array(Math.max(2 * out.length, outPos + length));
    grown.set(out.subarray(0, outPos));
    out = grown;
  };
  const crossFade = (length: number, fadeOutAt: number, fadeInAt: number) => {
    reserve(length);
    for (let t = 0; t < length; t++) {
      out[outPos + t] =
        (samples[fadeOutAt + t]! * (length - t) + samples[fadeInAt + t]! * t) / length;
    }
    outPos += length;
  };

  let pos = 0;
  let copyLeft = 0;
  let end = -1;
  while (pos + maxRequired <= samples.length) {
    // Once less than two periods of real input are left, the output ends
    // after what it holds plus that rest at the tempo (Sonic's flush), so the
    // padding is cut and the last syllable is not.
    if (end < 0 && pos + maxRequired > input.length) {
      end = outPos + Math.round((input.length - pos) / tempo);
    }
    if (copyLeft > 0) {
      const length = Math.min(copyLeft, maxRequired);
      reserve(length);
      out.set(samples.subarray(pos, pos + length), outPos);
      outPos += length;
      pos += length;
      copyLeft -= length;
      continue;
    }
    const period = findPeriod(pos);
    if (tempo > 1) {
      // Two periods become one. From 2x on, only part of the merged period
      // is kept so the output still advances at the tempo.
      let length = period;
      if (tempo >= 2) length = Math.max(1, Math.trunc(period / (tempo - 1)));
      else copyLeft = Math.trunc((period * (2 - tempo)) / (tempo - 1));
      crossFade(length, pos, pos + period);
      pos += period + length;
    } else {
      // One period becomes two: copied, then cross-faded back into itself.
      let length = period;
      if (tempo < 0.5) length = Math.max(1, Math.trunc((period * tempo) / (1 - tempo)));
      else copyLeft = Math.trunc((period * (2 * tempo - 1)) / (1 - tempo));
      reserve(period);
      out.set(samples.subarray(pos, pos + period), outPos);
      outPos += period;
      crossFade(length, pos + period, pos);
      pos += length;
    }
  }

  return out.slice(0, Math.min(outPos, end));
};
