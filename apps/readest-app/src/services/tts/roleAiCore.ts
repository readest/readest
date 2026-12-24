import { generateText } from 'ai';
import { getAIProvider } from '@/services/ai/providers';
import type { AISettings } from '@/services/ai/types';
import type { TTSRoleGender } from '@/types/book';

// AI assistance for multi-role narration. Uses the provider configured in
// Settings → AI Assistant; no extra keys or local relay are introduced.

export interface AiCastSuggestion {
  name: string;
  aliases: string[];
  gender: TTSRoleGender;
}

export interface QuoteBlock {
  core: string;
  paragraph: string;
  paragraphIndex: number;
}

export interface SpeakerAnswer {
  core: string;
  speaker: string | null;
}

const AI_CAST_SYSTEM_PROMPT = `You identify the cast of a novel from excerpts of its text.
Return ONLY a JSON array of objects, one per speaking character, with keys "name", "aliases" (array of strings) and "gender" ("female", "male", or "").
Use the name the text itself uses, keep aliases short, and do not invent characters. If there are no characters, return [].`;

const AI_SPEAKER_SYSTEM_PROMPT = `You attribute quoted dialogue in a novel to its speaker.
You are given numbered quoted blocks. Return ONLY a JSON array with one entry per block, in the same order: the character's name as a string, or null when the quote is narration / the speaker cannot be determined.
Use only names from the supplied cast. Do not add explanations.`;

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

/**
 * Fold a fresh pass into the stored blocks. Only the quotes present in this
 * pass are replaced, so attributing the current section never erases the
 * answers saved for other sections.
 */
export const mergeSpeakerBlocks = (
  existing: readonly { core: string; speaker: string | null }[],
  fresh: readonly SpeakerAnswer[],
  paragraphs: readonly string[],
): { core: string; speaker: string | null }[] => {
  const replaced = new Set(quoteBlocksOf(paragraphs).map((block) => block.core));
  return [
    ...existing.filter((block) => !replaced.has(block.core)),
    ...fresh.map((answer) => ({ core: answer.core, speaker: answer.speaker })),
  ];
};

const extractJsonArray = (raw: string): unknown[] | null => {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const normalizeGender = (value: unknown): TTSRoleGender =>
  value === 'female' || value === 'male' ? value : '';

export const parseCastAnswer = (raw: string): AiCastSuggestion[] => {
  const array = extractJsonArray(raw);
  const out: AiCastSuggestion[] = [];
  const seen = new Set<string>();
  const add = (name: string, aliases: string[], gender: TTSRoleGender) => {
    const clean = name.trim().slice(0, 24);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push({
      name: clean,
      aliases: aliases
        .map((alias) =>
          String(alias ?? '')
            .trim()
            .slice(0, 24),
        )
        .filter((alias) => alias && alias !== clean)
        .slice(0, 10),
      gender,
    });
  };
  if (array) {
    for (const item of array) {
      if (typeof item === 'string') {
        add(item, [], '');
      } else if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        add(
          String(record['name'] ?? ''),
          Array.isArray(record['aliases']) ? record['aliases'].map(String) : [],
          normalizeGender(record['gender']),
        );
      }
      if (out.length >= 60) break;
    }
    return out;
  }
  for (const line of raw.split(/\r?\n/)) {
    const [name, aliasPart, genderPart] = line.split('|');
    if (!name?.trim()) continue;
    add(
      name,
      (aliasPart ?? '').split(/[,，、]/),
      normalizeGender((genderPart ?? '').trim().toLowerCase()),
    );
    if (out.length >= 60) break;
  }
  return out;
};

export const parseSpeakerAnswer = (raw: string, count: number): (string | null)[] => {
  const array = extractJsonArray(raw);
  const answers: (string | null)[] = [];
  const source = array ?? raw.split(/\r?\n/).map((line) => line.trim());
  for (let i = 0; i < count; i += 1) {
    const value = source[i];
    if (value === null || value === undefined) {
      answers.push(null);
    } else if (typeof value === 'string') {
      const name = value.trim();
      answers.push(!name || name === '-' || name.toLowerCase() === 'null' ? null : name);
    } else {
      answers.push(null);
    }
  }
  return answers;
};

const callModel = async (aiSettings: AISettings, system: string, prompt: string) => {
  const provider = getAIProvider(aiSettings);
  const result = await generateText({
    model: provider.getModel(),
    system,
    prompt,
  });
  return result.text;
};

/** Ask the configured model for the cast appearing in a batch of paragraphs. */
export const aiCreateCast = async (
  aiSettings: AISettings,
  paragraphs: readonly string[],
): Promise<AiCastSuggestion[]> => {
  if (!paragraphs.length) return [];
  const prompt = paragraphs.map((text, index) => `${index}|${text}`).join('\n');
  return parseCastAnswer(await callModel(aiSettings, AI_CAST_SYSTEM_PROMPT, prompt));
};

/** Ask the configured model to attribute each quoted block to a cast name. */
export const aiDetectSpeakers = async (
  aiSettings: AISettings,
  paragraphs: readonly string[],
  castNames: readonly string[] = [],
  batchSize = 8,
): Promise<SpeakerAnswer[]> => {
  const blocks = quoteBlocksOf(paragraphs);
  if (!blocks.length) return [];
  const castHint = castNames.length ? `Cast: ${castNames.join(', ')}\n` : '';
  const answers: SpeakerAnswer[] = [];
  for (let start = 0; start < blocks.length; start += batchSize) {
    const batch = blocks.slice(start, start + batchSize);
    const prompt = `${castHint}Quoted blocks:\n${batch
      .map((block, index) => `${index}|${block.core}`)
      .join('\n')}`;
    const parsed = parseSpeakerAnswer(
      await callModel(aiSettings, AI_SPEAKER_SYSTEM_PROMPT, prompt),
      batch.length,
    );
    for (let i = 0; i < batch.length; i += 1) {
      answers.push({ core: batch[i]!.core, speaker: parsed[i] ?? null });
    }
  }
  return answers;
};
