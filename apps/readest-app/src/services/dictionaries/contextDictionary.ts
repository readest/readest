/**
 * AI context dictionary (#5544).
 *
 * Explains a selected word or phrase as it is used in the passage around it,
 * through one of the user's OpenAI-compatible custom translators. The prompt
 * asks for a JSON dictionary entry so the provider can render it with the
 * same typography as the other dictionary cards.
 */
import type { CustomTranslator } from '@/types/translation';
import { md5Fingerprint } from '@/utils/md5';
import { renderPrompt } from '@/services/translators/custom/prompts';
import { onDeviceInputChars, prepareOnDevice } from '@/services/translators/custom/onDevice';
import {
  generateChatText,
  loadSDK,
  stripReasoning,
} from '@/services/translators/custom/openaiCompatible';

const REQUEST_TIMEOUT_MS = 60_000;
const MAX_CACHE_ENTRIES = 100;

export const CONTEXT_DICTIONARY_PROMPT = `You are a contextual dictionary inside an ebook reader. The reader selected a word or phrase in a book written in {{sourceLang}} and wants to know what it means in this passage.

Use the surrounding passage to pick the sense intended here, not just the most common one. Ground the entry only in the provided passage and do not invent facts about the book.
Write grammar, definition, explanation, example explanations and synonym nuances in {{targetLang}}. Keep the headword, example sentences and synonyms in the language of the book. Write pronunciation as IPA.
If the selection is a whole sentence or longer, explain what it means in context and leave pronunciation, grammar, examples and synonyms empty.
If a field is uncertain, leave it empty rather than guessing.

Return only valid JSON with this shape:
{
  "headword": "the selected text in its dictionary form",
  "pronunciation": "/IPA/",
  "grammar": "part of speech or usage pattern",
  "definition": "concise meaning in this context",
  "explanation": "how the selected text works in this passage",
  "examples": [{"sentence": "another example sentence", "explanation": "what the example shows"}],
  "synonyms": [{"phrase": "an alternative word or phrase", "nuance": "how it differs here"}]
}
Give at most 2 examples and at most 3 synonyms.`;

export interface ContextLookupInput {
  text: string;
  before: string;
  after: string;
  sourceLang?: string;
  targetLang: string;
  bookTitle?: string;
  bookAuthor?: string;
}

export interface ContextLookupOptions {
  systemPrompt?: string;
  maxOutputTokens?: number;
  onUpdate?: (entry: ContextEntry) => void;
}

export interface ContextEntry {
  /** Custom prompts return free-form Markdown instead of the built-in JSON entry. */
  markdown?: string;
  headword: string;
  pronunciation?: string;
  grammar?: string;
  definition: string;
  explanation?: string;
  examples: { sentence: string; explanation: string }[];
  synonyms: { phrase: string; nuance: string }[];
}

const BLOCK_SELECTOR = 'p, li, blockquote, dd, dt, td, th, h1, h2, h3, h4, h5, h6, pre, figcaption';

const blockOf = (node: Node): Element | null => {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  // Each word of a PDF line can have a wrapper of its own
  return (
    element?.closest(BLOCK_SELECTOR) ?? element?.closest('foliate-word')?.parentElement ?? element
  );
};

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The text before and after a selection: its own paragraph plus the one on
 * either side, cut to `maxChars` per side at a word boundary next to the
 * selection.
 */
export const buildSelectionContext = (
  range: Range,
  maxChars = 1000,
): { before: string; after: string } => {
  const doc = range.startContainer.ownerDocument!;
  const first = blockOf(range.startContainer);
  const last = blockOf(range.endContainer);

  const head = doc.createRange();
  if (first) head.setStartBefore(first);
  head.setEnd(range.startContainer, range.startOffset);
  const tail = doc.createRange();
  tail.setStart(range.endContainer, range.endOffset);
  if (last) tail.setEndAfter(last);
  else tail.collapse(true);

  const before = normalize(`${first?.previousElementSibling?.textContent ?? ''} ${head}`);
  const after = normalize(`${tail} ${last?.nextElementSibling?.textContent ?? ''}`);
  return {
    before: before.length > maxChars ? before.slice(-maxChars).replace(/^\S*\s+/, '') : before,
    after: after.length > maxChars ? after.slice(0, maxChars).replace(/\s+\S*$/, '') : after,
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readString = (record: Record<string, unknown>, key: string): string => {
  const value = record[key];
  return typeof value === 'string' ? value.trim() : '';
};

const readList = <T>(value: unknown, read: (item: Record<string, unknown>) => T | null): T[] =>
  Array.isArray(value)
    ? value.filter(isRecord).flatMap((item) => {
        const out = read(item);
        return out ? [out] : [];
      })
    : [];

export const parseContextEntry = (reply: string): ContextEntry => {
  const text = stripReasoning(reply);
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('The AI provider returned an invalid reply.');
  }
  return readContextEntry(parsed);
};

const readContextEntry = (parsed: unknown): ContextEntry => {
  if (!isRecord(parsed)) throw new Error('The AI provider returned an invalid reply.');
  const definition = readString(parsed, 'definition');
  if (!definition) throw new Error('The AI provider returned an incomplete entry.');
  return {
    headword: readString(parsed, 'headword'),
    pronunciation: readString(parsed, 'pronunciation') || undefined,
    grammar: readString(parsed, 'grammar') || undefined,
    definition,
    explanation: readString(parsed, 'explanation') || undefined,
    examples: readList(parsed['examples'], (item) => {
      const sentence = readString(item, 'sentence');
      return sentence ? { sentence, explanation: readString(item, 'explanation') } : null;
    }),
    synonyms: readList(parsed['synonyms'], (item) => {
      const phrase = readString(item, 'phrase');
      return phrase ? { phrase, nuance: readString(item, 'nuance') } : null;
    }),
  };
};

/** The reply stopped after part of the entry was already shown (#7861). */
export class IncompleteEntryError extends Error {}

const cache = new Map<string, ContextEntry>();

export const __clearContextCacheForTests = () => cache.clear();

export const lookupInContext = async (
  translator: CustomTranslator,
  input: ContextLookupInput,
  signal: AbortSignal,
  options: ContextLookupOptions = {},
): Promise<ContextEntry> => {
  if (translator.type === 'apple-intelligence') {
    // Each side gets half of what fits Apple's small on-device window.
    const side = Math.floor(
      onDeviceInputChars((await prepareOnDevice(input.targetLang)).contextSize) / 2,
    );
    input = { ...input, before: input.before.slice(-side), after: input.after.slice(0, side) };
  }
  const customPrompt = options.systemPrompt?.trim();
  const system = renderPrompt(customPrompt || CONTEXT_DICTIONARY_PROMPT, {
    sourceLang: input.sourceLang || 'AUTO',
    targetLang: input.targetLang,
    bookTitle: input.bookTitle,
    bookAuthor: input.bookAuthor,
  });
  const maxOutputTokens =
    Number.isSafeInteger(options.maxOutputTokens) && options.maxOutputTokens! > 0
      ? options.maxOutputTokens
      : undefined;
  const prompt = JSON.stringify({
    selectedText: input.text,
    before: input.before,
    after: input.after,
    bookTitle: input.bookTitle ?? '',
    bookAuthor: input.bookAuthor ?? '',
  });
  const key = md5Fingerprint(
    JSON.stringify([
      translator.id,
      translator.updatedAt,
      translator.model,
      system,
      prompt,
      maxOutputTokens,
    ]),
  );
  const cached = cache.get(key);
  if (cached) return cached;

  signal.throwIfAborted();
  // Our own controller rather than the caller's signal: the popup aborts every
  // lookup when it closes, and tauriFetch leaves an unhandled rejection when a
  // finished request's signal fires (see openaiCompatible.ts).
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
  const onProgress = () => {
    clearTimeout(timer);
    timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
  };
  signal.addEventListener('abort', abort, { once: true });
  let shown = false;
  try {
    const [{ parsePartialJson }] = await loadSDK();
    const text = await generateChatText(translator, {
      system,
      prompt,
      maxOutputTokens,
      maxRetries: 1,
      abortSignal: controller.signal,
      onProgress,
      onText: async (reply) => {
        if (!options.onUpdate || signal.aborted) return;
        const markdown = stripReasoning(reply);
        // A leading reasoning block may itself arrive across several chunks.
        if (!markdown || '<think>'.startsWith(markdown) || markdown.startsWith('<think>')) return;
        if (customPrompt) {
          options.onUpdate({
            headword: input.text,
            definition: '',
            examples: [],
            synonyms: [],
            markdown,
          });
          shown = true;
          return;
        }
        const start = markdown.indexOf('{');
        if (start < 0) return;
        const { value } = await parsePartialJson(markdown.slice(start).replace(/\s*```\s*$/, ''));
        if (!isRecord(value) || !readString(value, 'definition') || signal.aborted) return;
        options.onUpdate(readContextEntry(value));
        shown = true;
      },
    }).catch((err: unknown) => {
      if (!shown || signal.aborted) throw err;
      throw new IncompleteEntryError(err instanceof Error ? err.message : String(err));
    });
    signal.throwIfAborted();
    const markdown = stripReasoning(text);
    if (!markdown) throw new Error('The AI provider returned an incomplete entry.');
    const entry: ContextEntry = customPrompt
      ? { headword: input.text, definition: '', examples: [], synonyms: [], markdown }
      : parseContextEntry(text);
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, entry);
    return entry;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
};
