import type { TTSRoleSpeakerMap } from '@/types/book';

// Pure helpers for batched speaker scanning. The model call lives in the
// dialog (loaded on demand) so the AI provider is not pulled into the reader's
// module graph at startup.

export type SpeakerBlock = TTSRoleSpeakerMap['blocks'][number];

export interface QuoteBlock {
  core: string;
  paragraph: string;
  paragraphIndex: number;
}

const QUOTE_RE = /[“「『"]([^”」』"]{1,200})[”」』"]/g;

/** Every quoted run across the paragraphs, in reading order. */
export const quoteBlocksOf = (paragraphs: readonly string[]): QuoteBlock[] => {
  const blocks: QuoteBlock[] = [];
  for (let i = 0; i < paragraphs.length; i += 1) {
    const paragraph = paragraphs[i]!;
    for (const match of paragraph.matchAll(QUOTE_RE)) {
      const core = match[1]!.trim();
      if (core) blocks.push({ core, paragraph, paragraphIndex: i });
    }
  }
  return blocks;
};

/** Merge scanned answers by the quote's own words, newest answer winning. */
export const mergeSpeakerBlocks = (
  existing: readonly SpeakerBlock[],
  incoming: readonly SpeakerBlock[],
): SpeakerBlock[] => {
  const byCore = new Map<string, string | null>();
  for (const block of existing) byCore.set(block.core, block.speaker);
  for (const block of incoming) byCore.set(block.core, block.speaker);
  return Array.from(byCore, ([core, speaker]) => ({ core, speaker }));
};

/** Split a book's paragraphs into bounded batches for model calls. */
export const chunkParagraphs = (paragraphs: readonly string[], size = 8): string[][] => {
  const out: string[][] = [];
  for (let start = 0; start < paragraphs.length; start += size) {
    out.push(paragraphs.slice(start, start + size));
  }
  return out;
};

/** Characters whose voices should be considered for a review picker. */
export const reviewSpeakerOptions = (
  tables: readonly { characters: readonly { name: string; aliases: string[] }[] }[],
): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const character of tables.flatMap((table) => table.characters)) {
    for (const name of [character.name, ...character.aliases]) {
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
    }
  }
  return out;
};
