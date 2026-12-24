import type { TTSRoleCharacter, TTSRoleSpeakerMap, TTSRoleTable } from '@/types/book';
import {
  createRoleDetectCarry,
  detectRolesInParagraph,
  type DetectedRole,
} from '@/services/tts/roleDetect';
import { findSpeakerAnswer, propagateSpeakersWithinBlock } from '@/services/tts/roleMarks';
import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';

// One spoken run inside a lyric line. `speaker` is the resolved character name,
// '' for narration; `markName` is the playback mark used to highlight it
// (e.g. "12" or a split run "12~1").
export type LyricFragment = {
  text: string;
  speaker: string;
  roleId: string;
  isNarration: boolean;
  continuation: boolean;
  markName: string;
};

// Fragments of one lyric line, aligned 1:1 with the `lines` array passed in.
// Every line gets at least one fragment, so callers can index freely.
export type LyricLineFragments = { fragments: LyricFragment[] };

const escapeSSML = (text: string): string =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const SYNTHETIC_LINE_RE = /^__l(\d+)(~\d+)?$/;

// Mirror the mark layout playback preprocesses for the section. Each line gets
// a unique synthetic mark name (`__l0`, `__l1`, …) so a punctuation-only line
// the parser drops (or two blocks that restart their mark names at "0") cannot
// shift the mapping back to its source line; the caller maps each parsed run
// back to the line's real mark name plus its `~k` suffix.
const lineSSML = (lines: readonly string[]): string =>
  `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN">${lines
    .map((text, index) => `<mark name="__l${index}"/>${escapeSSML(text)}`)
    .join('')}</speak>`;

/**
 * Split display lyric lines into speaker/narration runs.
 *
 * The lines go through the same quoted-attribution split and role detection
 * playback uses, so a sentence like `林岚说道：“走吧。”` becomes a narration run
 * and a 林岚 run, and a wedged tag between two quotes becomes its own
 * narration run too. `speakerMap` (manual corrections first, then AI blocks) is
 * applied with the same lookup playback uses, and a quote spanning a block
 * break inherits its owner across the runs of the same block.
 *
 * `markNames` are the section's real foliate mark names, one per line; the
 * fragments carry these plus the `~k` suffix the split assigns, so the lyric
 * sheet can match the mark name the engine is speaking.
 */
export const buildLyricFragments = (
  lines: readonly string[],
  tables: readonly TTSRoleTable[],
  speakerMap?: TTSRoleSpeakerMap,
  markNames?: readonly string[],
  lang = 'zh-CN',
): LyricLineFragments[] => {
  if (!lines.length) return [];
  const names = lines.map((_, index) => String(markNames?.[index] ?? index));
  // With no cast there is nothing to label: one narration fragment per line so
  // callers need no special case.
  if (!tables.length) {
    return lines.map((text, index) => ({
      fragments: [
        {
          text: String(text || ' '),
          speaker: '',
          roleId: '',
          isNarration: true,
          continuation: false,
          markName: names[index] ?? String(index),
        },
      ],
    }));
  }

  const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(lineSSML(lines)), lang);
  const entries = marks.map((mark) => {
    const matched = SYNTHETIC_LINE_RE.exec(mark.name);
    const line = matched ? Number(matched[1]) : -1;
    const suffix = matched?.[2] ?? '';
    return {
      mark,
      line,
      // Keep the section's real mark name plus the split suffix (`12` / `12~1`).
      markName:
        line >= 0 && line < names.length ? `${names[line] ?? String(line)}${suffix}` : mark.name,
    };
  });
  const sentences = entries.map(({ mark }) => ({ name: mark.name, text: mark.text }));
  const detected = detectRolesInParagraph(sentences, tables, createRoleDetectCarry());

  const byName = new Map<string, { character: TTSRoleCharacter; tableId: string }>();
  const byId = new Map<string, TTSRoleCharacter>();
  for (const table of tables) {
    for (const character of table.characters) {
      byId.set(character.id, character);
      if (!byName.has(character.name.toLowerCase())) {
        byName.set(character.name.toLowerCase(), { character, tableId: table.id });
      }
      for (const alias of character.aliases) {
        if (!byName.has(alias.toLowerCase())) {
          byName.set(alias.toLowerCase(), { character, tableId: table.id });
        }
      }
    }
  }
  // Manual corrections and AI answers override the rule layer per run, exactly
  // as playback resolves the voice that will be heard. Accepted answers also
  // own their quote block, so sibling runs adopt the answered speaker instead
  // of keeping an old rule-layer owner.
  const forcedOwners = new Map<
    number,
    { roleId: string; tableId: string; gender: DetectedRole['gender'] }
  >();
  for (let index = 0; index < detected.length; index += 1) {
    const item = detected[index]!;
    const answer = findSpeakerAnswer(sentences[index]?.text ?? '', speakerMap);
    if (!answer) continue;
    const found = answer.speaker ? byName.get(answer.speaker.toLowerCase()) : undefined;
    // An answer naming the listener the rule layer explicitly ruled out is
    // dropped, just as playback drops it.
    if (found && found.character.id === item.avoidId) continue;
    (item as DetectedRole).dialogue = !!found;
    (item as DetectedRole).roleId = found?.character.id ?? '';
    (item as DetectedRole).tableId = found?.tableId ?? '';
    if (found && item.block && !forcedOwners.has(item.block)) {
      forcedOwners.set(item.block, {
        roleId: found.character.id,
        tableId: found.tableId,
        gender: item.gender,
      });
    }
  }
  propagateSpeakersWithinBlock(detected, forcedOwners);

  // Group the flat detected array back under its source line. The synthetic
  // `__l<line>` name (plus the split's `~k` suffix) is assigned before parsing,
  // so a line the parser drops (punctuation-only text) never shifts later
  // lines, and repeated real mark names (foliate restarts at "0" per block)
  // cannot collide.
  const byLine = new Map<number, Omit<LyricFragment, 'continuation'>[]>();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const item = detected[index];
    if (entry.line < 0 || entry.line >= lines.length) continue;
    const resolved = item?.dialogue && item.roleId ? byId.get(item.roleId) : undefined;
    const speaker = resolved?.name ?? '';
    const bucket = byLine.get(entry.line) ?? [];
    bucket.push({
      text: String(entry.mark.text || '').trim() || ' ',
      speaker,
      roleId: resolved?.id ?? '',
      isNarration: !speaker,
      markName: entry.markName,
    });
    byLine.set(entry.line, bucket);
  }

  // Mark continuation: a narration run is always labelled (never a dot). A
  // dialogue run is a dot when the previous run in reading order was dialogue
  // by the same speaker; otherwise it starts a new label.
  let previousSpeaker = '';
  let previousWasNarration = true;
  const result: LyricLineFragments[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const bucket = byLine.get(lineIndex);
    if (!bucket?.length) {
      result.push({
        fragments: [
          {
            text: String(lines[lineIndex] || ' '),
            speaker: '',
            roleId: '',
            isNarration: true,
            continuation: false,
            markName: names[lineIndex] ?? String(lineIndex),
          },
        ],
      });
      previousSpeaker = '';
      previousWasNarration = true;
      continue;
    }
    const fragments = bucket.map((part) => {
      const continuation =
        !part.isNarration &&
        !previousWasNarration &&
        !!part.speaker &&
        part.speaker === previousSpeaker;
      previousSpeaker = part.isNarration ? '' : part.speaker;
      previousWasNarration = part.isNarration;
      return { ...part, continuation };
    });
    result.push({ fragments });
  }
  return result;
};
