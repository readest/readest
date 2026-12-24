import type { TTSRoleGender, TTSRoleSpeakerMap, TTSRoleTable, TTSRoleVoice } from '@/types/book';
import { createRoleDetectCarry, detectRolesInParagraph, type DetectedRole } from './roleDetect';

// Add a voice attribute to the marks that a role table resolved. The engine
// reads the voice from the mark, so the sentence is spoken in its character's
// voice rather than the language's single default.
export const injectMarkVoices = (ssml: string, voices: Map<string, string>): string =>
  ssml.replace(/<mark\b([^>]*)>/g, (tag: string, attrs: string) => {
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
    const voice = name ? voices.get(name) : undefined;
    if (!voice) return tag;
    if (/\svoice="[^"]*"/.test(tag)) return tag.replace(/\svoice="[^"]*"/, ` voice="${voice}"`);
    return tag.replace(/\s*\/?>$/, (tail: string) => ` voice="${voice}"${tail.trimStart()}`);
  });

export interface MarkSentence {
  name: string;
  text: string;
  language?: string;
}

// Matching key for a quoted run: punctuation the spoke copy normalises away
// (dashes to commas, ellipses/dots to spaces, middle dots/asterisks to spaces)
// and the quote marks themselves carry no identity, so both sides go through
// the same rewrite before containment is checked. That keeps a stored answer
// such as `等等——别走。` matching the preprocessed mark text `等等,,别走。`.
const quoteWordsOf = (text: string): string =>
  String(text ?? '')
    .replace(/[–—]/g, ',')
    .replace(/\.{3,}/g, '   ')
    .replace(/……/g, '  ')
    .replace(/\*/g, ' ')
    .replace(/·/g, ' ')
    .replace(/[“”「」『』"]/g, '')
    .replace(/\s+/g, '');

/**
 * Find the stored speaker answer (a manual correction first, then an AI block)
 * for one mark's text.
 *
 * Answers are keyed by a quote's own words. A mark normally holds the whole
 * quote, but a quoted-attribution split can leave a run with only part of it
 * (or a quote can be read from its middle), so containment is checked both
 * ways: the longest quote mentioned in the run wins, else the tightest stored
 * quote that encloses it.
 */
export const findSpeakerAnswer = (
  text: string,
  speakerMap?: TTSRoleSpeakerMap,
): { core: string; speaker: string | null } | undefined => {
  const hay = quoteWordsOf(text);
  if (!speakerMap || hay.length < 2) return undefined;
  const pick = (cores: readonly string[]): string | undefined => {
    const containing = cores
      .filter((core) => {
        const needle = quoteWordsOf(core);
        return needle.length >= 2 && hay.includes(needle);
      })
      .sort((a, b) => quoteWordsOf(b).length - quoteWordsOf(a).length)[0];
    if (containing !== undefined) return containing;
    return cores
      .filter((core) => {
        const body = quoteWordsOf(core);
        return body.length >= 2 && body.includes(hay);
      })
      .sort((a, b) => quoteWordsOf(a).length - quoteWordsOf(b).length)[0];
  };
  if (speakerMap.manual) {
    const core = pick(Object.keys(speakerMap.manual));
    if (core !== undefined) return { core, speaker: speakerMap.manual[core] ?? null };
  }
  const block = pick(speakerMap.blocks.map((item) => item.core));
  if (block === undefined) return undefined;
  const found = speakerMap.blocks.find((item) => item.core === block);
  return found ? { core: block, speaker: found.speaker ?? null } : undefined;
};

type BlockOwner = { roleId: string; tableId: string; gender: DetectedRole['gender'] };

/**
 * A quote spanning several marks (or a paragraph break) has one speaker, but
 * only one of its runs may carry a resolved name. `forcedOwners` are answers
 * (manual or AI) accepted for a block; they win over the rule-layer owner
 * detection filled in, and every other run of the block adopts the same
 * speaker. Block 0 is the narration sentinel and never a quote block.
 */
export const propagateSpeakersWithinBlock = (
  detected: readonly DetectedRole[],
  forcedOwners?: ReadonlyMap<number, BlockOwner>,
): number => {
  const ownerByBlock = new Map<number, BlockOwner>();
  if (forcedOwners) {
    for (const [block, owner] of forcedOwners) ownerByBlock.set(block, owner);
  }
  for (const item of detected) {
    if (!item.dialogue || !item.block || !item.roleId) continue;
    if (!ownerByBlock.has(item.block)) {
      ownerByBlock.set(item.block, {
        roleId: item.roleId,
        tableId: item.tableId,
        gender: item.gender,
      });
    }
  }
  let changed = 0;
  for (const item of detected) {
    if (!item.dialogue || !item.block) continue;
    const owner = ownerByBlock.get(item.block);
    if (!owner) continue;
    // A listener the rule layer vetoed for this quote must not inherit it.
    if (item.avoidId && item.avoidId === owner.roleId) continue;
    if (item.roleId === owner.roleId && item.tableId === owner.tableId) continue;
    (item as { roleId: string }).roleId = owner.roleId;
    (item as { tableId: string }).tableId = owner.tableId;
    if (!item.gender) {
      (item as { gender: DetectedRole['gender'] }).gender = owner.gender;
    }
    changed += 1;
  }
  return changed;
};

/**
 * Resolve a voice for each mark of a paragraph. Rule detection proposes the
 * speaker; stored AI answers keyed by a quote's own words override it per
 * quoted block (so annotated books and mid-paragraph seeks still match).
 * Manual per-line corrections win over AI answers; a null answer marks
 * narration.
 *
 * Accepted answers are written onto the detected assignments BEFORE the
 * block-owner propagation and voice selection, so an answered run's siblings
 * in the same quote block take the same speaker instead of keeping the old
 * rule-layer voice.
 */
export const resolveRoleVoices = (
  sentences: readonly MarkSentence[],
  tables: readonly TTSRoleTable[],
  voiceFor: (roleId: string, lang: string) => TTSRoleVoice | null,
  speakerMap?: TTSRoleSpeakerMap,
  defaultLang = 'en',
  fallbackFor?: (
    kind: 'narration' | 'dialogue' | TTSRoleGender,
    lang: string,
  ) => TTSRoleVoice | null,
): Map<string, string> => {
  const detected = detectRolesInParagraph(
    sentences.map(({ name, text }) => ({ name, text })),
    tables,
    createRoleDetectCarry(),
  );
  const byName = new Map<string, TTSRoleCharacterLike>();
  for (const table of tables) {
    for (const character of table.characters) {
      // Tables are ordered by priority (own before global); keep the first.
      const entry = {
        id: character.id,
        name: character.name,
        aliases: character.aliases,
        tableId: table.id,
      };
      if (!byName.has(character.name.toLowerCase())) {
        byName.set(character.name.toLowerCase(), entry);
      }
      for (const alias of character.aliases) {
        if (!byName.has(alias.toLowerCase())) byName.set(alias.toLowerCase(), entry);
      }
    }
  }
  const forcedOwners = new Map<number, BlockOwner>();
  for (let i = 0; i < detected.length; i += 1) {
    const item = detected[i]!;
    const answer = findSpeakerAnswer(sentences[i]?.text ?? '', speakerMap);
    if (!answer) continue;
    const character = answer.speaker ? byName.get(answer.speaker.toLowerCase()) : undefined;
    // The rule layer's listener veto ("X认为…"): an answer naming X is dropped.
    if (character && character.id === item.avoidId) continue;
    const dialogue = !!character;
    (item as { dialogue: boolean }).dialogue = dialogue;
    (item as { roleId: string }).roleId = character?.id ?? '';
    (item as { tableId: string }).tableId = character?.tableId ?? '';
    if (dialogue && item.block && character && !forcedOwners.has(item.block)) {
      forcedOwners.set(item.block, {
        roleId: character.id,
        tableId: character.tableId,
        gender: item.gender,
      });
    }
  }
  propagateSpeakersWithinBlock(detected, forcedOwners);
  const voices = new Map<string, string>();
  for (let i = 0; i < detected.length; i += 1) {
    const item = detected[i]!;
    const lang = sentences[i]?.language || defaultLang;
    const dialogue = item.dialogue;
    let voice: TTSRoleVoice | null = dialogue && item.roleId ? voiceFor(item.roleId, lang) : null;
    // Fall back to the pool's narration / gender / generic-dialogue buckets.
    if (!voice?.voiceUri && fallbackFor) {
      voice = dialogue
        ? (fallbackFor(item.gender || 'dialogue', lang) ?? fallbackFor('dialogue', lang))
        : fallbackFor('narration', lang);
    }
    if (voice?.voiceUri) voices.set(item.name, voice.voiceUri);
    else voices.delete(item.name);
  }
  return voices;
};

type TTSRoleCharacterLike = {
  id: string;
  name: string;
  aliases: string[];
  tableId: string;
};
