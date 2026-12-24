import { TTSMark } from '@/services/tts/types';
import {
  code6392to6391,
  inferLangFromScript,
  isSameLang,
  isValidLang,
  speechLangCode,
} from './lang';

const cleanTextContent = (text: string) =>
  text.replace(/\r\n/g, '  ').replace(/\r/g, ' ').replace(/\n/g, ' ').trimStart();

// SSML is XML: text put into it escapes &, < and > (and quotes), and text read
// out of it (XMLSerializer writes &amp;, &lt; and &gt;) is unescaped again, so
// a voice is given `a < b & c`, never `a &lt; b &amp; c`.
export const escapeXML = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const XML_ESCAPES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXMLText = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ESCAPES[name]!);

export const genSSML = (lang: string, text: string, voice: string, rate: number) => {
  return `
    <speak version="1.0" xml:lang="${lang}">
      <voice name="${voice}">
        <prosody rate="${rate}" >
            ${escapeXML(text)}
        </prosody>
      </voice>
    </speak>
  `;
};

export const genSSMLRaw = (text: string) => {
  return `
    <speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en"><mark name="-1"/>${escapeXML(text)}</speak>
  `;
};

function* getLanguageBlocks(ssml: string) {
  let depth = 0;
  let start = 0;
  let openEnd = 0;
  let lang = '';
  for (const match of ssml.matchAll(/<lang\s+xml:lang="([^"]+)"[^>]*>|<\/lang>/g)) {
    const tag = match[0];
    const index = match.index!;
    if (match[1]) {
      if (tag.endsWith('/>')) continue;
      if (depth === 0) {
        start = index;
        openEnd = index + tag.length;
        lang = match[1];
      }
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0) {
        yield { start, end: index + tag.length, lang, content: ssml.slice(openEnd, index) };
      }
    }
  }
}

const removeLanguageBlocks = (ssml: string, keep: (lang: string) => boolean) => {
  let result = '';
  let from = 0;
  for (const { start, end, lang } of getLanguageBlocks(ssml)) {
    if (keep(lang)) continue;
    result += ssml.slice(from, start);
    from = end;
  }
  return result + ssml.slice(from);
};

export const parseSSMLLang = (ssml: string, primaryLang?: string): string => {
  let lang = 'en';
  const match = ssml.match(/xml:lang\s*=\s*"([^"]+)"/);
  if (match && match[1]) {
    const parts = match[1].split('-');
    lang =
      parts.length > 1
        ? `${parts[0]!.toLowerCase()}-${parts[1]!.toUpperCase()}`
        : parts[0]!.toLowerCase();

    lang = code6392to6391(lang) || lang;
    if (!isValidLang(lang)) {
      lang = 'en';
    }
  }
  primaryLang = code6392to6391(primaryLang?.toLowerCase() || '') || primaryLang;
  // `en` is what we fall back to when nothing declared a language, and it is
  // also what authoring tools stamp on their own: Word leaves `<body
  // lang="EN-US">` on every converted EPUB. foliate reads the nearest ancestor
  // with a lang, so that body beats the book's own `<html lang="vi">` and the
  // whole book gets read by an English voice. Treat the regional variants the
  // same way as bare `en` and let the book's declared language win.
  const isDefaultEnglish = lang.split('-')[0] === 'en';
  if (isDefaultEnglish && primaryLang && !isSameLang(lang, primaryLang)) {
    lang = primaryLang.split('-')[0]!.toLowerCase();
  }
  // The text between the tags, for counting only (never rendered). Joined
  // without a space so a word cut by an inline tag stays one word.
  const text = removeLanguageBlocks(ssml, () => false)
    .split(/<[^>]*>/)
    .join('');
  return inferLangFromScript(unescapeXMLText(text), lang);
};

const isValidMark = (mark: string, keepPunctuationMarks = false) => {
  const trimmed = mark.trim();
  if (!trimmed || trimmed.length === 0) {
    return false;
  }
  if (!keepPunctuationMarks && /^[\p{P}\p{S}]+$/u.test(trimmed)) {
    return false;
  }
  return true;
};

export interface ParseSSMLMarksOptions {
  keepPunctuationMarks?: boolean;
}

export const parseSSMLMarks = (
  ssml: string,
  primaryLang?: string,
  options?: ParseSSMLMarksOptions,
) => {
  const defaultLang = parseSSMLLang(ssml, primaryLang) || 'en';
  ssml = ssml.replace(/<speak[^>]*>/i, '').replace(/<\/speak>/i, '');

  let plainText = '';
  const marks: TTSMark[] = [];

  let activeMark: string | null = null;
  let activeOrigin: string | undefined;
  let activeVoice: string | undefined;
  let currentLang = defaultLang;
  const langStack: string[] = [];

  // A tag cuts a sentence into fragments. The language comes from all of the
  // sentence's text in one language scope (the paragraph's own, or one <lang>
  // block), so a fragment holding only a stray ideograph (between two
  // <break/>s, say) doesn't get a voice of its own. The text is kept as
  // written, spaces included, so the words on either side of a tag stay apart.
  let scope = 0;
  let scopeCount = 0;
  const scopeStack: number[] = [];
  const scopeText = new Map<string, string>();
  const markScopes: string[] = [];

  const tagRegex = /<(\/?)(\w+)([^>]*)>|([^<]+)/g;

  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(ssml)) !== null) {
    if (match[4]) {
      const rawText = unescapeXMLText(match[4]);
      const text = cleanTextContent(rawText);
      const key = `${activeMark}\u0000${scope}`;
      scopeText.set(key, (scopeText.get(key) ?? '') + rawText);
      if (text && activeMark && isValidMark(text, options?.keepPunctuationMarks)) {
        const offset = plainText.length;
        plainText += text;
        marks.push({
          offset,
          name: activeMark,
          text,
          language: currentLang,
          ...(activeVoice ? { voice: activeVoice } : {}),
          ...(activeOrigin ? { originName: activeOrigin } : {}),
        });
        markScopes.push(key);
      } else {
        plainText += cleanTextContent(rawText);
      }
    } else {
      const isEnd = match[1] === '/';
      const tagName = match[2];
      const attr = match[3];

      if (tagName === 'mark' && !isEnd) {
        const nameMatch = attr?.match(/name="([^"]+)"/);
        if (nameMatch) {
          activeMark = nameMatch[1]!;
        }
        const originMatch = attr?.match(/origin="([^"]+)"/);
        activeOrigin = originMatch ? originMatch[1]! : undefined;
        const voiceMatch = attr?.match(/voice="([^"]+)"/);
        activeVoice = voiceMatch ? voiceMatch[1]! : undefined;
      } else if (tagName === 'lang') {
        if (!isEnd) {
          langStack.push(currentLang);
          scopeStack.push(scope);
          scope = ++scopeCount;
          const langMatch = attr?.match(/xml:lang="([^"]+)"/);
          if (langMatch) {
            currentLang = langMatch[1]!;
          }
        } else {
          currentLang = langStack.pop() ?? defaultLang;
          scope = scopeStack.pop() ?? 0;
        }
      }
    }
  }

  marks.forEach((mark, i) => {
    const text = scopeText.get(markScopes[i]!)!;
    mark.language = inferLangFromScript(text, mark.language) || mark.language;
  });

  return { plainText, marks };
};

// Cut an utterance down to the sentence at `markName`: everything from the
// next <mark> on is dropped, so the engine ends where that sentence ends.
export const truncateSSMLAfterMark = (ssml: string, markName: string): string => {
  const doc = new DOMParser().parseFromString(ssml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return ssml;
  const marks = Array.from(doc.getElementsByTagName('mark'));
  const index = marks.findIndex((mark) => mark.getAttribute('name') === markName);
  const cut = index >= 0 ? marks[index + 1] : undefined;
  if (!cut) return ssml;
  let node: Node = cut;
  while (node.parentNode && node !== doc.documentElement) {
    while (node.nextSibling) node.parentNode.removeChild(node.nextSibling);
    node = node.parentNode;
  }
  cut.remove();
  return new XMLSerializer().serializeToString(doc);
};

// A sentence that quotes speech next to its attribution tag is one mark to
// foliate: `Intl.Segmenter` ends sentences on 。/!/?, not on a colon or a
// comma before an opening quote. That leaves the narrator's tag sharing the
// dialogue mark, so it is read in the speaker's voice.
//
// Split those marks into per-speaker runs:
// - lead-in before an opening quote: `林岚说道：“走吧。”` or `她犹豫着，“别走！”`;
// - a wedged tag between two quoted runs: `“走吧，”林岚说，“等等。”`;
// - a trailing beat after a closing quote that ends the mark:
//   `“走吧。”林岚看了一眼门口，`
// Child runs get unique names (`3~1`, `3~2`) and an `origin` pointing at the
// original foliate mark, so voice injection and highlighting still line up
// with the book's sentence range.
const ATTRIBUTION_VERB =
  /(?:说|道|问|答|喊|叫|嚷|吼|回应|回答|追问|嘟囔|嘀咕|笑道|叹道|冷笑|大声|咆哮|抱怨|插嘴|建议|提醒|打断|咕哝|低语|怒吼|哼道)/;

// A closing quote, then the tag, then the next opening quote:
// `…”林岚说，“…`. The tag is whatever sits between them.
const WEDGED_TAG = /[”」』"]([^“”「」『』"<>]{1,24}?)(?=[“「『"])/g;

// A comma before an opening quote is too weak a signal on its own (it also
// precedes quoted citations such as `他所谓的“帮忙”`), so the quote itself has
// to look like an utterance: at least four characters and either sentence
// punctuation or enough length to be a real line.
const looksLikeSpeech = (rest: string): boolean => {
  // A quote that is still OPEN when the mark ends is an utterance too: foliate
  // ends a mark at 。, so a spoken line longer than one sentence leaves its
  // closing quote in a LATER mark. The length test still rejects a bare quoted
  // word (`他所谓的“帮忙` stays whole).
  const matched = /^[“「『"]([\s\S]*?)[”」』"]/.exec(rest) ?? /^[“「『"]([\s\S]*)$/.exec(rest);
  const text = matched?.[1] ?? '';
  if (text.length < 4) return false;
  return /[。！？!?…]/.test(text) || text.length >= 10;
};

// A narrator beat wedged between two quoted runs with no speech verb at all
// (`…林岚，”苏棠打了个寒战，似乎没有留意，“要是…`) still belongs to the
// narrator. Require a concrete action complement so `“苹果，”香蕉，“梨子。”`
// stays untouched.
const GESTURE_WEDGE = /[”」』"]([^“”「」『』"<>]{2,60}?)(?=[“「『"])/g;
const GESTURE_BEAT =
  /(?:打了个寒战|咧嘴一笑|摇了摇头|点了点头|瞟了一眼|瞪了一眼|看了[一她他])|(?:\S{2,4}(?:寒战|雪糕|留意|苦笑|冷笑))/;

// A closing quote followed by the narrator's beat that runs to the END of this
// mark. foliate terminates the mark at 。, so `“…”播音员说到这里，咧嘴一笑，`
// sits wholly inside one mark with the next opening quote in the FOLLOWING
// mark; WEDGED_TAG cannot see it. Only cut when the tail names speech or a
// concrete action, so a plain tail such as `“你好。”` stays one piece.
const TRAILING_BEAT = /[”」』"]([^“”「」『』"<>]{2,60})$/g;

/** Positions inside a mark's body where a run boundary belongs. */
const attributionCuts = (body: string): number[] => {
  const cuts = new Set<number>();
  // Lead-in: a colon right before an opening quote, with a speech verb in front
  // of it (`说道：“`, `唱道：“`). Requiring the verb keeps `名单如下：“…”` whole —
  // there the quoted words are cited, not spoken.
  for (const matched of body.matchAll(/[：:]\s*(?=[“「『"])/g)) {
    if (!ATTRIBUTION_VERB.test(body.slice(0, matched.index))) continue;
    cuts.add(matched.index + matched[0].length);
  }
  // Lead-in ending in a comma: `她犹豫着，“别走！”`. No verb test — the clause
  // describes an action as often as speech, and either way it belongs to the
  // narrator, not to whoever is quoted.
  for (const matched of body.matchAll(/[，,]\s*(?=[“「『"])/g)) {
    const at = matched.index + matched[0].length;
    if (!looksLikeSpeech(body.slice(at))) continue;
    cuts.add(at);
  }
  // Wedged tag between two quoted runs.
  for (const matched of body.matchAll(WEDGED_TAG)) {
    if (!ATTRIBUTION_VERB.test(matched[1]!)) continue;
    cuts.add(matched.index + 1);
    cuts.add(matched.index + matched[0].length);
  }
  for (const matched of body.matchAll(GESTURE_WEDGE)) {
    if (!GESTURE_BEAT.test(matched[1]!)) continue;
    cuts.add(matched.index + 1);
    cuts.add(matched.index + matched[0].length);
  }
  for (const matched of body.matchAll(TRAILING_BEAT)) {
    const tail = matched[1]!;
    if (!ATTRIBUTION_VERB.test(tail) && !GESTURE_BEAT.test(tail)) continue;
    cuts.add(matched.index + 1);
  }
  return [...cuts].sort((a, b) => a - b);
};

/**
 * Split the marks of an SSML fragment at quoted-attribution boundaries.
 *
 * A mark body that is plain text and has at least one boundary becomes several
 * marks: the first keeps the original name, later runs are `<name>~1`,
 * `<name>~2`, and every run carries `origin="<name>"` for highlighting. Marks
 * with inline tags are left untouched (their quote positions would be
 * unreliable).
 */
export const splitQuotedAttributionMarks = (ssml: string): string => {
  const markRe = /(<mark\b[^>]*?\/?>)([\s\S]*?)(?=<mark\b[^>]*?\/?>|<\/speak>|$)/gi;
  return ssml.replace(markRe, (whole: string, openTag: string, body: string) => {
    const name = /name="([^"]+)"/.exec(openTag)?.[1];
    // Only plain-text territories: inline tags (<lang>, <emphasis>) would make
    // the quote positions unreliable, so leave those sentences untouched.
    if (!name || !body || body.includes('<')) return whole;
    const cuts = attributionCuts(body);
    if (!cuts.length) return whole;
    const parts: string[] = [];
    let from = 0;
    for (const cut of cuts) {
      if (cut <= from || cut >= body.length) continue;
      parts.push(body.slice(from, cut));
      from = cut;
    }
    parts.push(body.slice(from));
    if (parts.length < 2) return whole;
    const tagFor = (childName: string) =>
      `${openTag
        .replace(/\s*\/?>$/, '')
        .replace(/\s*origin="[^"]*"/, '')
        .replace(/name="[^"]*"/, `name="${childName}"`)} origin="${name}"/>`;
    return parts.map((part, index) => tagFor(index ? `${name}~${index}` : name) + part).join('');
  });
};

export const findSSMLMark = (charIndex: number, marks: TTSMark[]) => {
  let left = 0;
  let right = marks.length - 1;
  let result: TTSMark | null = null;

  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    const mark = marks[mid]!;

    if (mark.offset <= charIndex) {
      result = mark;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }

  return result;
};

export const filterSSMLWithLang = (
  ssml: string,
  targetLang: string,
  primaryLang?: string,
): string => {
  const mainLang = parseSSMLLang(ssml, primaryLang);

  const filterCode = (lang: string) => speechLangCode(code6392to6391(lang.toLowerCase()) || lang);
  const target = filterCode(targetLang);
  const matchesTarget = (lang: string) => filterCode(lang) === target;

  if (speechLangCode(mainLang) === target) {
    return removeLanguageBlocks(ssml, matchesTarget);
  }

  // An inline foreign phrase can introduce a nested <lang> tag inside a
  // translation. Keep the full outer block and its original marks together.
  const langBlocks = [...getLanguageBlocks(ssml)].filter((block) => matchesTarget(block.lang));

  if (langBlocks.length > 0) {
    const speakOpenMatch = ssml.match(/<speak[^>]*>/i);
    const speakCloseMatch = ssml.match(/<\/speak>/i);

    if (!speakOpenMatch || !speakCloseMatch) {
      return ssml;
    }

    const combinedContent = langBlocks
      .map((block) => {
        const match = ssml.slice(block.start, block.end);
        const firstMarkIndex = block.content.search(/<mark\b[^>]*\/>/i);
        const textBeforeFirstMark = block.content
          .slice(0, firstMarkIndex < 0 ? undefined : firstMarkIndex)
          .replace(/<[^>]+>/g, '')
          .trim();
        if (!textBeforeFirstMark) return match;

        // Foliate can place the mark for the first translated sentence
        // immediately before its <lang> block. Keep that existing mark when
        // source text is filtered out, even when later translated sentences
        // already have marks of their own.
        const precedingMarks = ssml.slice(0, block.start).match(/<mark\b[^>]*\/>/gi);
        const precedingMark = precedingMarks?.at(-1);
        if (!precedingMark) return match;

        return match.replace(/(<lang\b[^>]*>)/i, `$1${precedingMark}`);
      })
      .join('');
    return `${speakOpenMatch[0]}${combinedContent}${speakCloseMatch[0]}`;
  }

  return ssml;
};
