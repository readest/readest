import type { TTSRoleGender, TTSRoleSpeakerMap, TTSRoleTable, TTSRoleVoice } from '@/types/book';
import { createRoleDetectCarry, detectRolesInParagraph } from './roleDetect';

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

/**
 * Resolve a voice for each mark of a paragraph. Rule detection proposes the
 * speaker; stored AI answers keyed by a quote's own words override it per
 * quoted block (so annotated books and mid-paragraph seeks still match).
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
  for (const character of tables.flatMap((table) => table.characters)) {
    // Tables are ordered by priority (own before global); keep the first.
    if (!byName.has(character.name.toLowerCase()))
      byName.set(character.name.toLowerCase(), character);
    for (const alias of character.aliases) {
      if (!byName.has(alias.toLowerCase())) byName.set(alias.toLowerCase(), character);
    }
  }
  const voices = new Map<string, string>();
  for (let i = 0; i < detected.length; i += 1) {
    const item = detected[i]!;
    const sentence = sentences[i];
    const lang = sentence?.language || defaultLang;
    let dialogue = item.dialogue;
    let voice: TTSRoleVoice | null = dialogue && item.roleId ? voiceFor(item.roleId, lang) : null;
    // Manual per-line corrections win over AI answers; a null manual value
    // marks narration. Otherwise the AI answer overrides the rule layer.
    const manualCore =
      speakerMap?.manual &&
      Object.keys(speakerMap.manual).find((core) => sentence?.text.includes(core));
    const answer =
      manualCore !== undefined
        ? { core: manualCore, speaker: speakerMap!.manual![manualCore]! }
        : speakerMap?.blocks.find((block) => sentence?.text.includes(block.core));
    if (answer) {
      const character = answer.speaker ? byName.get(answer.speaker.toLowerCase()) : undefined;
      // The rule layer's listener veto ("X认为…"): an answer naming X is dropped.
      if (!character || character.id !== item.avoidId) {
        voice = character ? voiceFor(character.id, lang) : null;
        // The AI settled the line as narration: its fallback is the narrator
        // bucket, not the dialogue bucket the rule layer guessed.
        if (!character) dialogue = false;
      }
    }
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

type TTSRoleCharacterLike = { id: string; name: string; aliases: string[] };
