import { md5 } from 'js-md5';
import { findDialogue } from '@/utils/dialogueHighlight';
import { speechLangCode } from '@/utils/lang';
import { escapeXML, unescapeXMLText } from '@/utils/ssml';
import { namePattern, startsWord } from '@/services/xray/names';
import type { KnownSpeakers } from './speakerStore';
import type { TTSCharacter } from './types';

type Span = { start: number; end: number };

const SENTENCE_END = /[.!?。！？…]/g;

// A title or a word in quotes (read “The Times”) is not speech. Speech has
// punctuation before its opening mark, or inside its closing one.
const isSpeech = (text: string, { start, end }: Span) =>
  /(?:^|[\p{Pd}\p{Pe}\p{Pf}\p{Po}])\s*$/u.test(text.slice(0, start)) ||
  /\p{P}\s*$/u.test(text.slice(start + 1, end - 1));

// — Speech, — said Ivan. — More speech. A dash opens the narration after
// punctuation or before a small letter; any other is part of the speech. The
// next dash closes it.
const findDashDialogue = (text: string, from: number): Span[] => {
  const spans: Span[] = [];
  let start = from;
  let speaking = true;
  for (const { 0: dash, index } of text.matchAll(/[—–―－]+/g)) {
    if (index < from) continue;
    const next = index + dash.length;
    if (!speaking) start = next;
    else if (/\p{P}\s*$/u.test(text.slice(start, index)) || /^\s*\p{Ll}/u.test(text.slice(next)))
      spans.push({ start, end: index });
    else continue;
    speaking = !speaking;
  }
  if (speaking) spans.push({ start, end: text.length });
  return spans;
};

/** What is spoken in a paragraph, in any language: by punctuation alone. */
const findSpeech = (text: string): Span[] => {
  const dash = /^\s*[—–―－]+/.exec(text);
  if (dash) return findDashDialogue(text, dash[0].length);
  return findDialogue(text).filter((span) => isSpeech(text, span));
};

const LISTENER_NEXT =
  /(?:[向对對朝问問叫命劝勸骂罵与與和同跟]|(?:^|[^这這那一两兩几幾])回|告[诉訴]|[指拉携攜][着著了]?)$/;

// 不等黛玉说话: someone else speaks. 待黛玉喊道：“…”: she does.
const WAITED_FOR_NEXT = /[等待]$/;
const SAYS = /^\p{sc=Han}?[道说說]\s*[:：]\s*$/u;

/**
 * Who says each span: the one character its tag names, else the one the
 * paragraph's tags name, else the one its narration names. Several, or none,
 * is nobody: a line in the wrong voice is worse than one in the reading voice.
 */
const findSpeakers = (
  text: string,
  spans: Span[],
  characters: TTSCharacter[],
): (TTSCharacter | undefined)[] => {
  const byName = new Map<string, TTSCharacter[]>();
  for (const character of characters) {
    for (const spaced of [character.name, ...character.aliases]) {
      const name = spaced.trim().replace(/\s+/g, ' ');
      if (name) byName.set(name, [...(byName.get(name) ?? []), character]);
    }
  }
  if (!byName.size) return [];
  const pattern = namePattern([...byName.keys()]);
  // In Chinese a name after 向, 问 and the like is whom it is said to (贾母向黛玉
  // 道：“…”), and so is one between any verb and the quote (贾母嘱咐黛玉：“…”).
  const isSpokenTo = (narration: string, { 0: name, index }: RegExpExecArray) => {
    const before = narration.slice(0, index);
    if (LISTENER_NEXT.test(before)) return true;
    const after = narration.slice(index + name.length);
    return /\p{sc=Han}$/u.test(before) && /^\s*[:：,，]\s*$/.test(after);
  };
  const isWaitedFor = (narration: string, { 0: name, index }: RegExpExecArray) =>
    WAITED_FOR_NEXT.test(narration.slice(0, index)) &&
    !SAYS.test(narration.slice(index + name.length));
  // Who is named, and for each time whether as the one it is said to.
  const named = (...narrations: string[]) => {
    const found = new Map<TTSCharacter, boolean[]>();
    for (const narration of narrations) {
      // Where the last one waited for ends: 等黛玉、宝玉坐下 waits for both.
      let waitedFor = -1;
      for (const match of narration.matchAll(pattern)) {
        if (!startsWord(narration, match)) continue;
        const spokenTo = isSpokenTo(narration, match);
        const isNext = waitedFor >= 0 && narration.slice(waitedFor, match.index) === '、';
        if (!spokenTo && (isNext || isWaitedFor(narration, match))) {
          waitedFor = match.index + match[0].length;
          continue;
        }
        for (const character of byName.get(match[0].replace(/\s+/g, ' ')) ?? []) {
          const times = found.get(character) ?? [];
          found.set(character, [...times, spokenTo]);
        }
      }
    }
    return [...found];
  };
  // Its sentences: a full stop in a name (Mr. Baker) ends none.
  const sentences = (narration: string) => {
    const names = [...narration.matchAll(pattern)];
    const ends = [...narration.matchAll(SENTENCE_END)].filter(
      ({ index }) =>
        !names.some((name) => index >= name.index && index < name.index + name[0].length),
    );
    return [...ends, { index: narration.length }].map(({ index }, i) =>
      narration.slice(i ? ends[i - 1]!.index + 1 : 0, index),
    );
  };
  const only = (found: Set<TTSCharacter>) => (found.size === 1 ? [...found][0] : undefined);

  // Narration between the spans: gaps[i] is before span i, the last after them all.
  const gaps = [...spans, { start: text.length, end: text.length }].map(({ start }, i) =>
    text.slice(spans[i - 1]?.end ?? 0, start),
  );
  const toSomeone: boolean[] = [];
  const tags = spans.map(({ start, end }, i) => {
    const before = gaps[i]!.trimEnd();
    // Tom said: “…”
    const lead = /[:：,，]$/.test(before) ? sentences(before).at(-1)! : '';
    // The name closest to the quote counts (贾母问黛玉，黛玉道：“…”).
    const leading = new Set<TTSCharacter>();
    for (const [character, spokenTo] of named(lead)) {
      if (spokenTo.at(-1)) toSomeone[i] = true;
      else leading.add(character);
    }
    if (/[:：]$/.test(lead)) return leading;
    // “…,” said Tom. A full stop before the closing mark ends the sentence, so
    // what follows is another; 。 doesn't (“走吧。”林岚说。).
    if (/\.\P{L}*$/u.test(text.slice(start, end))) return leading;
    const after = gaps[i + 1]!;
    // Tom said, “…” Anna said, “…”
    if (leading.size && i + 1 < spans.length && /[:：,，]\s*$/.test(after)) return leading;
    const following = new Set<TTSCharacter>();
    for (const [character, spokenTo] of named(sentences(after)[0]!)) {
      if (spokenTo[0]) toSomeone[i] = true;
      else following.add(character);
    }
    return new Set([...leading, ...following]);
  });
  const [person, ...others] = named(...gaps);
  const paragraph =
    only(new Set(tags.flatMap((tag) => [...tag]))) ??
    (person && !others.length && !person[1].includes(true) ? person[0] : undefined);
  // Said to someone named, by someone who isn't: not by who else is about.
  return tags.map((tag, i) => (tag.size || toSomeone[i] ? only(tag) : paragraph));
};

const readText = (ssml: string, before = '') => {
  const tokens = ssml.split(/(<[^>]*>)/);
  const texts = tokens.map((token, i) => (i % 2 ? '' : unescapeXMLText(token)));
  // A line break of the source is a space, as it is on the page.
  return { tokens, texts, text: (before + texts.join('')).replace(/[\r\n]/g, ' ') };
};

/**
 * What is kept about a paragraph is kept by this, not by its place: a book's
 * file can change. The page can have a line break after a chapter's last one.
 */
export const paragraphKey = (text: string) => md5(text.trim());

/** A paragraph, its quotes, and who says each of them where a name next to it tells. */
export interface Dialogue {
  text: string;
  quotes: Span[];
  speakers: (TTSCharacter | undefined)[];
}

export const readDialogue = (ssml: string, characters: TTSCharacter[]): Dialogue => {
  const { text } = readText(ssml);
  const quotes = findSpeech(text);
  const speakers = findSpeakers(text, quotes, characters);
  return { text, quotes, speakers: quotes.map((_, i) => speakers[i]) };
};

/**
 * Who says each quote of a paragraph: whom the reader picked, else the one a
 * name next to it tells, else the one the AI found. Nobody is the reading voice.
 */
export const whoSpeaks = (
  { text, speakers }: Pick<Dialogue, 'text' | 'speakers'>,
  characters: TTSCharacter[],
  { found, picked }: KnownSpeakers,
): (TTSCharacter | undefined)[] => {
  const key = paragraphKey(text);
  const byId = (id?: string | null) => characters.find((character) => character.id === id);
  return speakers.map((speaker, i) => {
    const pick = picked?.[key]?.[i];
    if (pick === '') return undefined;
    return byId(pick) ?? speaker ?? byId(found?.[key]?.[i]);
  });
};

/** The quotes of a paragraph someone says in a row: nobody is the reading voice, as the reader picked or for want of a name. */
export interface Speech {
  speaker?: TTSCharacter;
  paragraph: string;
  quotes: number[];
}

/** What is said, and by whom, in each sentence of a paragraph, by the name of its mark. */
export const speechByMark = (
  ssml: string,
  characters: TTSCharacter[],
  known: KnownSpeakers,
): Map<string, Set<Speech>> => {
  const { tokens, texts } = readText(ssml);
  const dialogue = readDialogue(ssml, characters);
  const paragraph = paragraphKey(dialogue.text);
  const speech: (Speech | undefined)[] = [];
  whoSpeaks(dialogue, characters, known).forEach((speaker, at) => {
    // Nobody is shown only where that is an answer: the AI's, or the reader's.
    if (!speaker && !known.found?.[paragraph] && known.picked?.[paragraph]?.[at] !== '') return;
    const before = speech[at - 1];
    speech[at] = before && before.speaker === speaker ? before : { speaker, paragraph, quotes: [] };
    speech[at].quotes.push(at);
  });
  const byMark = new Map<string, Set<Speech>>();
  let mark = '';
  let offset = 0;
  tokens.forEach((token, i) => {
    mark = /^<mark\s+name="([^"]+)"/.exec(token)?.[1] ?? mark;
    const from = offset;
    offset += texts[i]!.length;
    dialogue.quotes.forEach(({ start, end }, at) => {
      const said = speech[at];
      if (!said || start >= offset || end <= from) return;
      byMark.set(mark, (byMark.get(mark) ?? new Set()).add(said));
    });
  });
  return byMark;
};

/**
 * Wraps what each character says in <voice>, so the engine reads it with their
 * voice and the narration around it with the reading voice. `lang` is the
 * paragraph's (speechLangCode), `before` its text ahead of an SSML that starts
 * partway through it, `known` what the reader and the AI say of its section.
 */
export const applyRoleVoices = (
  ssml: string,
  characters: TTSCharacter[],
  lang: string,
  before = '',
  known: KnownSpeakers = {},
): string => {
  const { tokens, texts, text } = readText(ssml, before);
  const spans = findSpeech(text);
  const named = findSpeakers(text, spans, characters);
  const speakers = whoSpeaks({ text, speakers: spans.map((_, i) => named[i]) }, characters, known);
  const voiced = spans.flatMap((span, i) => {
    const speaker = speakers[i];
    return speaker ? [{ ...span, voices: speaker.voices }] : [];
  });
  if (!voiced.length) return ssml;

  let offset = before.length;
  // The paragraph's language, and those of the <lang> blocks open in it.
  const langs = [lang];
  return tokens
    .map((token, i) => {
      const block = /^<lang\s+xml:lang="([^"]+)"/.exec(token);
      if (block) langs.push(speechLangCode(block[1]!));
      else if (token === '</lang>') langs.pop();
      const from = offset;
      offset += texts[i]!.length;
      const cuts = voiced.flatMap(({ start, end, voices }) => {
        // One for the paragraph can be multilingual.
        const voice = voices[langs.at(-1)!] ?? voices[lang];
        return voice && start < offset && end > from ? [{ start, end, voice }] : [];
      });
      if (i % 2 || !cuts.length) return token;
      let out = '';
      let at = from;
      const slice = (end: number) => escapeXML(texts[i]!.slice(at - from, end - from));
      for (const { start, end, voice } of cuts) {
        out += slice(Math.max(start, from));
        at = Math.max(start, from);
        // Encoded, so no text clean-up can change the id.
        const name = encodeURIComponent(voice).replaceAll('*', '%2A').replaceAll('.', '%2E');
        out += `<voice name="${name}">${slice(Math.min(end, offset))}</voice>`;
        at = Math.min(end, offset);
      }
      return out + slice(offset);
    })
    .join('');
};
