export type TTSGranularity = 'sentence' | 'word';

export type TTSHighlightGranularity = 'word' | 'sentence';

export type TTSMediaMetadataMode = 'sentence' | 'paragraph' | 'chapter';

// Mini player card style: 'full' is the pre-#5162 (0.11.18) card with book
// cover, book title, chapter + timestamps; 'minimal' is the chrome-free card.
export type TTSPlayerStyle = 'full' | 'minimal';

export type TTSHighlightOptions = {
  style: 'highlight' | 'underline' | 'strikethrough' | 'squiggly' | 'outline';
  color: string;
};

// The language of a voice that reads any language (ISO 639 "multiple
// languages"). Its preference is kept under this code, not the book's.
export const MULTILINGUAL_LANG = 'mul';

export type TTSVoice = {
  id: string;
  name: string;
  lang: string;
  disabled?: boolean;
  // Premium voices: the plan that unlocks them, shown as a badge.
  tier?: 'plus' | 'pro';
  // A trait the engine spells into the voice id, shown as a badge instead of
  // in the name.
  variant?: 'multilingual' | 'expressive';
  // A name the user's own service gave, shown as is: run through the
  // translator, one that matches a UI string would come out translated.
  literalName?: boolean;
  // Shown as a badge and used to filter; absent when the engine does not say.
  gender?: 'female' | 'male';
};

export type TTSVoicesGroup = {
  id: string;
  name: string;
  voices: TTSVoice[];
  disabled?: boolean;
  // Named by the user (their own service): shown as is, like a voice's literalName.
  literalName?: boolean;
  // The client that speaks these voices (its persisted name), so a picker can
  // preview a voice and remember it as a language's default.
  engine?: string;
};

export type TTSMark = {
  offset: number;
  name: string;
  text: string;
  language: string;
  // The voice of the character who says it (roleVoices.ts); the language's
  // own reads the rest.
  voice?: string;
  // Only a tag is between it and the mark before: they can be parts of a word.
  adjoins?: boolean;
  // The sentences requested together with it, itself among them.
  passage?: string[];
};

/** Someone who speaks in a book, and the voice that reads their lines. */
export interface TTSCharacter {
  id: string;
  name: string;
  aliases: string[];
  /** As the AI that found who speaks read it, for giving them a voice. */
  gender?: 'female' | 'male';
  /** Voice id by language code (speechLangCode). */
  voices: Record<string, string>;
  /** Those of them they were given; any other the reader picked. */
  assigned?: Record<string, string>;
}

/** A book's characters, each read in a voice of their own when `enabled`. */
export interface TTSRoles {
  enabled: boolean;
  characters: TTSCharacter[];
  /** When they were last changed: the clock they sync on. */
  updatedAt?: number;
}
