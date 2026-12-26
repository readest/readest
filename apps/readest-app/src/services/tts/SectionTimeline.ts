// Virtual playback timeline over one section's sentences.
//
// The section is never concatenated into a real audio stream; this table plus
// prefix-summed durations IS the "whole chapter audio" the scrubber and the
// media session expose. Durations are stored at rate 1.0 and resolved
// per-sentence as measured (exact, from the duration store) or estimated
// (per-voice calibration falling back to script defaults); outputs divide by
// the playback rate at read time so rate changes are a pure rescale.
//
// Timeline sentences come from foliate's getSentences enumeration, which uses
// the same walker/filter/granularity as the live TTS instance — ranges are
// document-ordered and 1:1 with the marks playback produces.

import { estimateSentenceSeconds, getMeasuredDuration } from './ttsDuration';

export interface TimelineSentence {
  blockIndex: number;
  markName: string;
  range: Range;
  text: string;
  // The line on the lyric sheet, where it isn't `text`: Word Lens glosses in
  // parentheses.
  lyric?: string;
  // Known-exact duration (seconds at rate 1.0), set only when the source
  // carries real timings — recorded narration read from EPUB Media Overlays.
  // It outranks the measured/estimated tiers and is not text-keyed, so two
  // identical sentences keep their own durations.
  duration?: number;
}

export class SectionTimeline {
  #sentences: TimelineSentence[];
  #lang: string;
  #voiceId: string;
  #rate = 1;
  #durations: number[] = [];
  #measured: boolean[] = [];
  #prefix: number[] = [];
  #total = 0;

  constructor(sentences: TimelineSentence[], lang: string, voiceId: string) {
    this.#sentences = sentences;
    this.#lang = lang;
    this.#voiceId = voiceId;
    this.refresh();
  }

  get length(): number {
    return this.#sentences.length;
  }

  // Sentence at an ordinal, for callers that address the timeline by index
  // rather than by time (the lyric view). Never round-trip an index through
  // seconds to get here: positionAt() divides by the rate and sentenceAtTime()
  // multiplies it back, and the float error can land a line early.
  sentenceAt(index: number): TimelineSentence | null {
    return this.#sentences[index] ?? null;
  }

  setVoice(voiceId: string): void {
    if (voiceId === this.#voiceId) return;
    this.#voiceId = voiceId;
    this.refresh();
  }

  setRate(rate: number): void {
    if (Number.isFinite(rate) && rate > 0) this.#rate = rate;
  }

  // Re-pull measured durations (playback and preload record them continuously)
  // and rebuild the prefix sums.
  refresh(): void {
    const n = this.#sentences.length;
    this.#durations = new Array<number>(n);
    this.#measured = new Array<boolean>(n);
    this.#prefix = new Array<number>(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const sentence = this.#sentences[i]!;
      const measured = sentence.duration ?? getMeasuredDuration(this.#voiceId, sentence.text);
      const duration =
        measured ?? estimateSentenceSeconds(sentence.text, this.#lang, this.#voiceId);
      this.#durations[i] = duration;
      // A sentence with nothing to speak (estimated at 0 s) is never
      // synthesized: it is as known as a measured one.
      this.#measured[i] = measured !== undefined || duration === 0;
      this.#prefix[i] = sum;
      sum += duration;
    }
    this.#total = sum;
  }

  // Seconds at the current rate.
  getDuration(): number {
    return this.#total / this.#rate;
  }

  // Where buffered audio ends, as a fraction of the timeline, while sentence
  // `index` plays: through the run of measured (synthesized) sentences that
  // starts there. Prefetched audio is measured as it arrives, so this is the
  // player's buffer bar; it stays correct when playback resumes mid-section.
  getBufferedFraction(index: number): number {
    if (this.#total <= 0 || index < 0 || index >= this.#durations.length) return 0;
    let end = this.#prefix[index]!;
    for (let i = index; i < this.#durations.length && this.#measured[i]; i++) {
      end += this.#durations[i]!;
    }
    return end / this.#total;
  }

  // Duration-weighted fraction of the timeline backed by measured (exact)
  // values — the scrubber shows "~" while this is low.
  getMeasuredFraction(): number {
    if (this.#total <= 0) return 0;
    let measuredSum = 0;
    for (let i = 0; i < this.#durations.length; i++) {
      if (this.#measured[i]) measuredSum += this.#durations[i]!;
    }
    return measuredSum / this.#total;
  }

  // Position (seconds at the current rate) of a sentence start plus an offset
  // within it, given in rate-1.0 media seconds.
  positionAt(index: number, withinMediaSec = 0): number {
    if (this.#sentences.length === 0 || index < 0) return 0;
    if (index >= this.#sentences.length) return this.getDuration();
    const clampedWithin = Math.min(Math.max(withinMediaSec, 0), this.#durations[index]!);
    return (this.#prefix[index]! + clampedWithin) / this.#rate;
  }

  // Map seconds (at the current rate) to a sentence, clamping past-the-end
  // seeks to the last sentence so an over-estimated total is never a dead
  // gesture. Null only for an empty timeline.
  sentenceAtTime(
    seconds: number,
  ): { index: number; sentence: TimelineSentence; withinMediaSec: number } | null {
    const n = this.#sentences.length;
    if (n === 0) return null;
    const target = Math.max(0, seconds) * this.#rate;
    let low = 0;
    let high = n - 1;
    let index = n - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const start = this.#prefix[mid]!;
      if (start <= target) {
        index = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    // Binary search finds the last sentence starting at or before the target;
    // past-the-end targets land on the final sentence by construction.
    const withinMediaSec = Math.min(
      Math.max(target - this.#prefix[index]!, 0),
      this.#durations[index]!,
    );
    return { index, sentence: this.#sentences[index]!, withinMediaSec };
  }

  // Locate the timeline sentence containing (or last starting at or before)
  // the given range. Returns -1 for ranges from another document (stale
  // timeline) or ranges before the first sentence.
  indexOfRange(range: Range): number {
    const n = this.#sentences.length;
    if (n === 0) return -1;
    try {
      let low = 0;
      let high = n - 1;
      let index = -1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (this.#sentences[mid]!.range.compareBoundaryPoints(Range.START_TO_START, range) <= 0) {
          index = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      return index;
    } catch {
      // WrongDocumentError: the section changed under us.
      return -1;
    }
  }
}
