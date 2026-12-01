import { FoliateView } from '@/types/view';
import { RsvpWord } from '@/services/rsvp/types';
import { extractWords, getChunkEnd, getWordDuration, WordTiming } from '@/services/rsvp/utils';

const MIN_WPM = 40;
const MAX_WPM = 1000;
const WPM_STEP = 5;
const MAX_CHUNK_SIZE = 4;

// A word that ends a sentence, optionally followed by closing quotes or brackets.
const SENTENCE_END = /[.!?…。！？][)"'”’»]*$/;

/** Detail of the `pacer-word` event: the word or chunk to highlight. */
export interface PacerWordDetail {
  range: Range;
  docIndex: number;
  index: number;
  wpm: number;
}

export interface PacerState {
  playing: boolean;
  wpm: number;
  chunkSize: number;
}

/**
 * Guided reading: moves through the section's words at a set speed, the
 * in-page counterpart of RSVP. It decides which word is current and when to
 * move on; listeners draw the highlight and turn pages.
 *
 * Events: `pacer-word` (PacerWordDetail), `pacer-state-change` (PacerState),
 * `pacer-request-next-page` (the section has no words left: go to the next
 * section and call `start()` again) and `pacer-stop` (clear the highlight).
 */
export class PacerController extends EventTarget {
  private view: FoliateView;
  private language?: string;
  private timing: WordTiming = {
    wpm: 250,
    punctuationPauseMs: 100,
    warmup: false,
    longWordDelay: false,
  };
  private chunkSize = 1;
  private words: RsvpWord[] = [];
  private docIndex = 0;
  private index = 0;
  private playing = false;
  private startTime = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(view: FoliateView, language?: string) {
    super();
    this.view = view;
    this.language = language;
  }

  get state(): PacerState {
    return { playing: this.playing, wpm: this.timing.wpm, chunkSize: this.chunkSize };
  }

  /** Plays the current section from the word at `cfi`, or from its first word. */
  start(cfi?: string): void {
    const { renderer } = this.view;
    const content = renderer.getContents().find((c) => c.index === renderer.primaryIndex);
    if (!content) return;
    this.docIndex = renderer.primaryIndex;
    // Blank frames between repeated words have no place on the page.
    this.words = extractWords(content.doc, this.docIndex, this.language).filter((w) => w.range);
    // A PDF's text layer puts each line in a box of its own, which is not a paragraph.
    if (this.view.book?.rendition?.layout === 'pre-paginated') {
      for (const word of this.words) word.blockEnd = false;
    }
    this.index = cfi ? this.indexAt(cfi, content.doc) : 0;
    this.playing = true;
    this.startTime = Date.now();
    this.emitState();
    this.show();
  }

  pause(): void {
    this.clearTimer();
    this.playing = false;
    this.emitState();
  }

  resume(): void {
    if (this.playing || !this.words.length) return;
    this.playing = true;
    this.startTime = Date.now();
    this.emitState();
    this.show();
  }

  stop(): void {
    this.clearTimer();
    this.playing = false;
    this.words = [];
    this.dispatchEvent(new Event('pacer-stop'));
    this.emitState();
  }

  /** Sets the speed, kept to 40–1000 wpm in steps of 5. Applies from the next word. */
  setWpm(wpm: number): void {
    this.timing.wpm = Math.min(MAX_WPM, Math.max(MIN_WPM, Math.round(wpm / WPM_STEP) * WPM_STEP));
    this.emitState();
  }

  /** Highlights 1–4 words at a time. Applies from the next chunk. */
  setChunkSize(size: number): void {
    this.chunkSize = Math.min(MAX_CHUNK_SIZE, Math.max(1, Math.round(size)));
    this.emitState();
  }

  /** Goes to the start of the sentence before the current one. */
  backSentence(): void {
    this.index = this.sentenceStart(Math.max(0, this.sentenceStart(this.index) - 1));
    this.show();
  }

  private sentenceStart(i: number): number {
    while (i > 0 && !this.isSentenceStart(i)) i--;
    return i;
  }

  private isSentenceStart(i: number): boolean {
    const prev = this.words[i - 1]!;
    return !!prev.blockEnd || SENTENCE_END.test(prev.text);
  }

  // The first word at or after `cfi`, or the section's first word when `cfi` is
  // elsewhere or resolves to nothing (as a PDF page's CFI can).
  private indexAt(cfi: string, doc: Document): number {
    const { index, anchor } = this.view.resolveCFI(cfi);
    const target: Range | null = index === this.docIndex ? anchor(doc) : null;
    if (!target) return 0;
    const i = this.words.findIndex(
      (w) => w.range!.compareBoundaryPoints(Range.START_TO_START, target) >= 0,
    );
    return Math.max(0, i);
  }

  // Highlights the current word or chunk and, while playing, times the move to the next.
  private show(): void {
    this.clearTimer();
    if (this.index >= this.words.length) {
      this.dispatchEvent(new Event('pacer-request-next-page'));
      return;
    }

    const end = getChunkEnd(this.words, this.index, this.chunkSize);
    const range = this.words[this.index]!.range!.cloneRange();
    const last = this.words[end - 1]!.range!;
    range.setEnd(last.endContainer, last.endOffset);
    const detail: PacerWordDetail = {
      range,
      docIndex: this.docIndex,
      index: this.index,
      wpm: this.timing.wpm,
    };
    this.dispatchEvent(new CustomEvent('pacer-word', { detail }));

    if (!this.playing) return;
    const elapsedMs = Date.now() - this.startTime;
    const duration = this.words
      .slice(this.index, end)
      .reduce((ms, word) => ms + getWordDuration(word, this.timing, elapsedMs), 0);
    this.timer = setTimeout(() => {
      this.index = end;
      this.show();
    }, duration);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private emitState(): void {
    this.dispatchEvent(new CustomEvent('pacer-state-change', { detail: this.state }));
  }
}
