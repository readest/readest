export interface RsvpWord {
  text: string;
  orpIndex: number;
  pauseMultiplier: number;
  range?: Range;
  docIndex?: number;
  cfi?: string; // Canonical Fragment Identifier for precise position tracking
  blockEnd?: boolean; // Last word of a paragraph, heading or other block
}

export interface RsvpState {
  active: boolean;
  playing: boolean;
  words: RsvpWord[];
  currentIndex: number;
  currentPartIndex: number;
  wpm: number;
  punctuationPauseMs: number;
  splitHyphens: boolean;
  cjkCharMode: boolean;
  startDelaySeconds: number;
  resumeDelaySeconds?: number; // Unset: resuming uses startDelaySeconds
  hasCJK: boolean;
  progress: number;
  chunkSize: number;
  warmup: boolean;
  longWordDelay: boolean;
}

export interface RsvpPosition {
  cfi: string;
  wordText: string;
}

export interface RsvpStopPosition {
  wordIndex: number;
  totalWords: number;
  text: string;
  range?: Range;
  docIndex?: number;
  cfi?: string; // Canonical Fragment Identifier for the stop position
}

export interface RsvpStartChoice {
  hasSavedPosition: boolean;
  hasSelection: boolean;
  selectionText?: string;
  selectionRange?: Range;
}
