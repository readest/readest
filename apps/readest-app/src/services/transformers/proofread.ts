import * as CFI from 'foliate-js/epubcfi.js';
import type { Transformer, TransformContext } from './types';
import { ProofreadRule } from '@/types/book';
import { useSettingsStore } from '@/store/settingsStore';
import { isWholeWord } from '@/utils/word';

interface NormalizedPattern {
  source: string;
  flags: string;
}

// Rules run on each other's output, so a few that each multiply the text make a
// section too long to open (#9542). Rules may double its text, or add this many
// characters to a shorter one.
const MIN_GROWTH_LIMIT = 100_000;

const isUnicodeWordChar = (char: string): boolean => /[\p{L}\p{N}_]/u.test(char || '');
const isUnicodePunctuationOnly = (text: string): boolean =>
  /^\p{P}+$/u.test(text) && !isUnicodeWordChar(text);
const hasUnicodeChars = (text: string): boolean => /[^\x00-\x7F]/.test(text);

// Books print "isn’t" where a keyboard types "isn't", so an apostrophe that
// touches a word in the pattern matches either. Other quote marks match as they
// are. Runs on the regex source, which can have a `\b` between the two.
const matchEitherApostrophe = (source: string): string =>
  source.replace(/([\p{L}\p{N}])['’]|['’](?=(?:\\b)?[\p{L}\p{N}])/gu, "$1['’]");
const straightApostrophes = (text: string): string => text.replace(/’/g, "'");

// Scripts that don't use spaces between words (no word boundaries)
// CJK: Chinese, Japanese, Korean
// Thai, Lao, Khmer, Myanmar, Tibetan
const NO_WORD_BOUNDARY_RANGES = [
  '\u4E00-\u9FFF', // CJK Unified Ideographs
  '\u3400-\u4DBF', // CJK Unified Ideographs Extension A
  '\u3000-\u303F', // CJK Symbols and Punctuation
  '\uFF00-\uFFEF', // Halfwidth and Fullwidth Forms
  '\u3040-\u309F', // Hiragana
  '\u30A0-\u30FF', // Katakana
  '\uAC00-\uD7AF', // Korean Hangul Syllables
  '\u0E00-\u0E7F', // Thai
  '\u0E80-\u0EFF', // Lao
  '\u1780-\u17FF', // Khmer
  '\u1000-\u109F', // Myanmar
  '\u0F00-\u0FFF', // Tibetan
].join('');

const isNoWordBoundaryChar = (char: string): boolean =>
  new RegExp(`[${NO_WORD_BOUNDARY_RANGES}]`).test(char || '');
const isPureNoWordBoundaryScript = (text: string): boolean =>
  new RegExp(`^[${NO_WORD_BOUNDARY_RANGES}]+$`).test(text);

// Whether a word goes on from one side of `index` to the other. Superscript
// digits, like a note's, and the variation selector of an emoji don't count.
const isLetterInWord = (char: string | undefined): boolean =>
  !!char && /(?!\p{VS})[\p{L}\p{Mn}\p{Nd}_]/u.test(char) && !isNoWordBoundaryChar(char);
const isInsideWord = (text: string, index: number): boolean =>
  isLetterInWord(text[index - 1]) && isLetterInWord(text[index]);

function normalizePattern(
  pattern: string,
  isRegex: boolean,
  caseSensitive = true,
  wholeWord = true,
): NormalizedPattern {
  const hasUnicode = hasUnicodeChars(pattern);

  let flags = hasUnicode ? 'ug' : 'g';
  if (!caseSensitive) flags += 'i';

  if (isRegex) {
    if (pattern.includes('\\b') || hasUnicode) return { source: pattern, flags };
    // Whole words only, but an end that isn't part of a word, like a bracket,
    // can be next to anything.
    const end = '(?:\\b|(?!\\w))';
    return { source: `${end}(?:${pattern})${end}`, flags };
  }

  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  if (hasUnicode || !wholeWord) {
    return { source: escaped, flags };
  }

  const startsWithPunctuation = /^[^\w\s]/.test(pattern);
  const endsWithPunctuation = /[^\w\s]$/.test(pattern);

  if (startsWithPunctuation || endsWithPunctuation) {
    const wordMatch = pattern.match(/[\w]+/);
    if (!wordMatch) return { source: escaped, flags };

    const wordPart = wordMatch[0];
    const wordStart = pattern.indexOf(wordPart);
    const wordEnd = wordStart + wordPart.length;
    const wordEscaped = wordPart.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const beforeWord = escaped.substring(0, wordStart);
    const afterWord = escaped.substring(wordEnd);
    return { source: `${beforeWord}\\b${wordEscaped}\\b${afterWord}`, flags };
  }

  return { source: `\\b${escaped}\\b`, flags };
}

function isValidMatch(text: string, match: RegExpExecArray, rule: ProofreadRule): boolean {
  if (!rule.isRegex) {
    const isCaseSensitive = rule.caseSensitive !== false;
    const matched = straightApostrophes(match[0]);
    const pattern = straightApostrophes(rule.pattern);
    const isExactMatch = isCaseSensitive
      ? matched === pattern
      : matched.toLowerCase() === pattern.toLowerCase();
    if (!isExactMatch) return false;
    if (rule.wholeWord === false) return true;
  }

  // The `\b` that normalizePattern adds only knows ASCII letters, so it takes the
  // "è" in "modèle" for the end of a word.
  const hasAddedBoundary =
    !hasUnicodeChars(rule.pattern) && !(rule.isRegex && rule.pattern.includes('\\b'));
  if (
    hasAddedBoundary &&
    (isInsideWord(text, match.index) || isInsideWord(text, match.index + match[0].length))
  ) {
    return false;
  }

  // Unicode punctuation has no word boundary of its own. Inspect the matched
  // text rather than the pattern so regex classes such as `[«»]` work without
  // changing the established behavior for symbols, combining marks, or words.
  // Scripts without word boundaries (CJK, Thai, Lao, Khmer, Myanmar, Tibetan)
  // continue to use the existing adjacent-character exception below.
  if (
    (hasUnicodeChars(rule.pattern) || (!rule.isRegex && hasUnicodeChars(match[0]))) &&
    !isUnicodePunctuationOnly(match[0]) &&
    !isPureNoWordBoundaryScript(rule.pattern)
  ) {
    const charBefore = text[match.index - 1] ?? '';
    const charAfter = text[match.index + match[0].length] ?? '';
    // Only check word boundaries if adjacent chars are from scripts that use word boundaries
    if (!isNoWordBoundaryChar(charBefore) && !isNoWordBoundaryChar(charAfter)) {
      if (isUnicodeWordChar(charBefore) || isUnicodeWordChar(charAfter)) {
        return false;
      }
    }
  }

  return true;
}

function applyReplacementMulti(
  textNodes: Text[],
  rule: ProofreadRule & { normalizedPattern: NormalizedPattern },
  maxLength: number,
): void {
  const { source, flags } = rule.normalizedPattern;
  let regex: RegExp;
  try {
    regex = new RegExp(rule.isRegex ? source : matchEitherApostrophe(source), flags);
  } catch {
    return;
  }

  const edits: Array<{ textNode: Text; matches: Array<{ index: number; length: number }> }> = [];
  let newLength = 0;

  for (const textNode of textNodes) {
    const text = textNode.data;
    newLength += text.length;
    const matches: Array<{ index: number; length: number }> = [];

    // matchAll moves on past an empty match, which exec finds again for ever.
    for (const match of text.matchAll(regex)) {
      if (!match[0] || !isValidMatch(text, match, rule)) continue;
      matches.push({ index: match.index, length: match[0].length });
      newLength += rule.replacement.length - match[0].length;
    }

    if (matches.length > 0) edits.push({ textNode, matches });
  }

  if (newLength > maxLength) {
    console.warn(`Proofread rule ${rule.id} skipped: it makes the section too long`);
    return;
  }

  for (const { textNode, matches } of edits) {
    const text = textNode.data;
    let newText = '';
    let end = 0;
    for (const m of matches) {
      newText += text.slice(end, m.index) + rule.replacement;
      end = m.index + m.length;
    }
    textNode.data = newText + text.slice(end);
  }
}

function applyReplacementSingle(
  doc: Document,
  rule: ProofreadRule & { normalizedPattern: NormalizedPattern },
): void {
  let regex: RegExp;
  try {
    regex = new RegExp(rule.normalizedPattern.source, `${rule.normalizedPattern.flags}y`);
  } catch {
    return;
  }

  const parts = CFI.parse(rule.cfi);
  if (parts.parent) {
    parts.parent.shift();
    let range = CFI.toRange(doc, parts) as Range | null;
    let startOffset = range?.startOffset ?? 0;
    // Rules for the whole book run after this one. If one made the text longer,
    // the saved place can be past its end here, so go back to the end.
    for (let past = 0; !range && past < 32; past++) {
      range = CFI.toRange(doc, { ...parts, end: parts.start }) as Range | null;
      startOffset = (range?.startOffset ?? 0) + past;
      parts.start.at(-1).at(-1).offset--;
    }
    if (range) {
      const startContainer = range.startContainer;
      const endContainer = range.endContainer;
      if (startContainer === endContainer && startContainer.nodeType === Node.TEXT_NODE) {
        const textNode = startContainer as Text;
        const text = textNode.textContent || '';

        const replace = (index: number, length: number) => {
          textNode.textContent =
            text.slice(0, index) + rule.replacement + text.slice(index + length);
        };

        // The same text can be there more than once, so the saved place comes
        // first. Whole word means there what it did in the popup, which lets a
        // phrase start or end inside a word.
        if (
          !rule.isRegex &&
          text.startsWith(rule.pattern, startOffset) &&
          isWholeWord(range, rule.pattern)
        ) {
          replace(startOffset, rule.pattern.length);
          return;
        }
        // Other rules can have moved the text: then take the nearest copy.
        for (let distance = 0; distance <= 32; distance++) {
          for (const index of [startOffset - distance, startOffset + distance]) {
            regex.lastIndex = index;
            const match = regex.exec(text);
            if (!match?.[0]) continue;
            if (rule.wholeWord !== false && !isValidMatch(text, match, rule)) continue;
            replace(match.index, match[0].length);
            return;
          }
        }
      }
    }
  }
}

// Spine step of a CFI: everything before the first indirection (`!`), or the
// whole path for a section CFI, which has none. `sections[i].cfi` is
// `epubcfi(/6/14)` and a selection made in it is `epubcfi(/6/14!/4/2,...)`.
const cfiSpineStep = (cfi?: string): string | undefined =>
  cfi?.match(/^epubcfi\((.*?)(?:!|\)$)/)?.[1];

/**
 * Whether a selection-scoped rule belongs to the section being transformed.
 * The rule's own CFI names its spine item, so prefer that: `sectionHref` holds
 * the TOC href at the reading position, which resolves to the nearest
 * preceding nav entry and therefore names a different file whenever a spine
 * item has no TOC entry of its own (#6148). Formats without spine CFIs
 * (markdown, where section ids are the spine index) fall back to the href.
 */
const inThisSection = (rule: ProofreadRule, ctx: TransformContext): boolean => {
  const ruleSpine = cfiSpineStep(rule.cfi);
  const ctxSpine = cfiSpineStep(ctx.sectionCfi);
  if (ruleSpine && ctxSpine) return ruleSpine === ctxSpine;
  return ctx.sectionHref?.split('#')[0] === rule.sectionHref?.split('#')[0];
};

function getTextNodes(doc: Document): Text[] {
  const walker = document.createTreeWalker(doc.body || doc.documentElement, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      if (parent?.tagName === 'SCRIPT' || parent?.tagName === 'STYLE') {
        return NodeFilter.FILTER_REJECT;
      }
      return node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });

  const textNodes: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    textNodes.push(node as Text);
  }
  return textNodes;
}

export const proofreadTransformer: Transformer = {
  name: 'proofread',

  transform: async (ctx, options) => {
    const { docType = 'text/html', onlyForTTS = false } =
      (options as {
        docType?: DOMParserSupportedType;
        onlyForTTS?: boolean;
      }) || {};
    const globalRules = useSettingsStore.getState().settings?.globalViewSettings?.proofreadRules;
    const bookRules = ctx.viewSettings.proofreadRules;
    const merged = [...(globalRules ?? []), ...(bookRules ?? [])].sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0),
    );
    if (!merged.length) return ctx.content;

    const processed = merged
      .filter((r) => r.enabled && !r.deletedAt && r.pattern.trim())
      .filter((r) => (onlyForTTS ? r.onlyForTTS : !r.onlyForTTS))
      .map((r) => ({
        ...r,
        normalizedPattern: normalizePattern(
          r.pattern,
          r.isRegex,
          r.caseSensitive !== false,
          r.wholeWord !== false,
        ),
      }));

    if (!processed.length) return ctx.content;

    const parser = new DOMParser();
    const doc = parser.parseFromString(ctx.content, docType);
    const textNodes = getTextNodes(doc);

    const byScope = {
      selection: processed.filter((r) => r.scope === 'selection'),
      book: processed.filter((r) => r.scope === 'book'),
      library: processed.filter((r) => r.scope === 'library'),
    };

    for (const rule of byScope.selection) {
      if (inThisSection(rule, ctx)) applyReplacementSingle(doc, rule);
    }

    // Measured after the selection rules: each replaces one place, so they can't
    // multiply the text.
    const length = textNodes.reduce((sum, node) => sum + node.length, 0);
    const maxLength = length + Math.max(length, MIN_GROWTH_LIMIT);

    for (const rule of [...byScope.book, ...byScope.library]) {
      applyReplacementMulti(textNodes, rule, maxLength);
    }

    return new XMLSerializer().serializeToString(doc);
  },
};
