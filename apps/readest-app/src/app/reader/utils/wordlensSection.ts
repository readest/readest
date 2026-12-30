import type { ConvertChineseVariant, ViewSettings } from '@/types/book';
import type { AppService } from '@/types/system';
import type { ProgressHandler } from '@/utils/transfer';
import { canTokenizeSource, getRankCutoff } from '@/services/wordlens/difficulty';
import type { GlossIndex } from '@/services/wordlens/glossIndex';
import { loadGlossIndex } from '@/services/wordlens/glossPacks';
import { planGlosses } from '@/services/wordlens/planner';
import type { GlossSource, VocabularyMarks } from '@/services/wordlens/types';
import {
  buildSectionTextModel,
  applyGlosses,
  clearGlosses,
  hasGlosses,
} from '@/app/reader/utils/wordlensRuby';
import { cutZh, isJiebaReady, initJieba } from '@/utils/jieba';
import { initSimpleCC, runSimpleCC } from '@/utils/simplecc';

/** Normalize a book language tag to its 2-letter base source code, or null. */
export const toWordLensSource = (lang?: string | null): string | null => {
  if (!lang) return null;
  const base = lang.toLowerCase().split('-')[0];
  return base || null;
};

/**
 * The en-zh pack stores Simplified glosses (ECDICT), and a Traditional hint
 * (zh-TW / zh-HK / zh-MO / zh-Hant) resolves to that same pack by base code.
 * Rather than ship a second pack per script, convert the glosses at render time
 * with the bundled OpenCC tables: Taiwan gets its phrase table (软件 → 軟體),
 * Hong Kong / Macau the HK table, plain zh-Hant the character-only conversion.
 */
export const glossChineseVariant = (hintTag: string): ConvertChineseVariant | null => {
  const subtags = hintTag.toLowerCase().split('-');
  if (subtags[0] !== 'zh') return null;
  const region = subtags[subtags.length - 1]; // zh-TW and zh-Hant-TW both end in tw
  if (region === 'tw') return 's2twp';
  if (region === 'hk' || region === 'mo') return 's2hk';
  return subtags.includes('hant') ? 's2t' : null;
};

interface RefreshContext {
  appService: AppService;
  bookLang?: string | null;
  /** App UI locale (full tag, e.g. zh-TW), used as the hint when none is selected. */
  appLang: string;
  /**
   * Whether the reader may silently download an uncached pack. Threaded to
   * loadGlossIndex → ensurePack; when false an uncached pack yields no glosses
   * (the user downloads it explicitly from the Word Lens sub-page).
   */
  allowDownload?: boolean;
  onProgress?: ProgressHandler;
  /** The reader's Learning / Mastered words for the book's language. */
  vocabulary?: VocabularyMarks;
  /**
   * Called after hints are drawn or removed. They reflow the text under the
   * highlights drawn on the page without resizing the section, so nothing else
   * tells the reader to redraw them.
   */
  onGlossesChanged?: () => void;
  /**
   * Runs each change to a section's hints. The reader passes one that keeps
   * the text in view in place: hints change the height of their lines.
   */
  keepPosition?: (doc: Document, change: () => void) => void;
}

const NO_PACK: GlossSource = { lookup: () => null };

// Per-document generation counter. Dragging the difficulty slider fires the
// settings effect repeatedly, producing overlapping refresh calls. A later call
// supersedes earlier ones: each call stamps its generation, and any call whose
// stamp is stale after the `await` bails before touching the DOM, so the latest
// refresh always builds and applies against a clean, un-glossed document.
const refreshGen = new WeakMap<Document, number>();

// What each section's hints were last drawn from. The reader refreshes every
// loaded section each time one loads; a section whose settings, words, pack
// and text haven't changed keeps its hints instead of unwrapping and redrawing
// them all. Its text changes when a translation is added, proofreading edits
// it, or hints are dropped (laying warichu out again rebuilds its text without
// them), and its first warichu is a new element when warichu is laid out again
// for a new column width, which moves where its lines split words.
const drawnWith = new WeakMap<
  Document,
  { inputs: string; index: GlossIndex | null; warichu: Element | null; text: string }
>();

const sectionText = (doc: Document) => doc.body?.textContent ?? '';

const drawInputs = (viewSettings: ViewSettings, ctx: RefreshContext) =>
  JSON.stringify([
    ctx.bookLang,
    viewSettings.wordLensHintLang || ctx.appLang,
    viewSettings.wordLensLevel,
    ctx.allowDownload,
    [...(ctx.vocabulary?.learning ?? [])],
    [...(ctx.vocabulary?.mastered ?? [])],
    [...(ctx.vocabulary?.grouped ?? [])],
  ]);

/** Re-render glosses for one section doc. Clears first, then injects if enabled. */
export const refreshSectionGlosses = async (
  doc: Document,
  viewSettings: ViewSettings,
  ctx: RefreshContext,
): Promise<void> => {
  // This runs fire-and-forget (`void refreshSectionGlosses(...)`), and its
  // post-await synchronous DOM work (buildSectionTextModel / planGlosses /
  // applyGlosses → range.insertNode) can throw. Contain everything so a failure
  // never escapes as an unhandledrejection.
  try {
    const myGen = (refreshGen.get(doc) ?? 0) + 1;
    refreshGen.set(doc, myGen);
    // Clearing unwraps the <ruby> under a live selection; redo the whole
    // refresh once it clears. The bump above drops any older pending draw.
    if (hasLiveSelection(doc)) {
      whenSelectionClears(doc, () => {
        if (refreshGen.get(doc) === myGen) void refreshSectionGlosses(doc, viewSettings, ctx);
      });
      return;
    }
    const source = toWordLensSource(ctx.bookLang);
    const hintTag = viewSettings.wordLensHintLang || ctx.appLang;
    const hint = hintTag.toLowerCase().split('-')[0] || '';
    const loadIndex = (from: string) =>
      loadGlossIndex(ctx.appService, from, hint, {
        onProgress: ctx.onProgress,
        allowDownload: ctx.allowDownload,
      });
    const drawn = drawnWith.get(doc);
    if (viewSettings.wordLensEnabled && source && drawn?.inputs === drawInputs(viewSettings, ctx)) {
      // The pack can change while the settings don't: a download that failed
      // succeeds, a pack is downloaded in another window or deleted here. The
      // text is compared after the pack loads, which may take a while.
      const index = await loadIndex(source);
      if (refreshGen.get(doc) !== myGen) return;
      if (
        index === drawn.index &&
        drawn.warichu === doc.querySelector('.warichu-head') &&
        drawn.text === sectionText(doc)
      ) {
        return;
      }
      drawnWith.delete(doc);
      return refreshSectionGlosses(doc, viewSettings, ctx);
    }
    // With Word Lens on, join the text even without hints to clear: a word
    // split across adjacent text nodes (a translation's unwrapped tags leave
    // them) can't be hinted.
    const keep = ctx.keepPosition ?? ((_: Document, change: () => void) => change());
    let cleared = false;
    const clear = () => {
      drawnWith.delete(doc);
      cleared = clearGlosses(doc, viewSettings.wordLensEnabled);
    };
    // Only removing hints moves the text; joining it doesn't.
    if (hasGlosses(doc)) keep(doc, clear);
    else clear();
    if (cleared) ctx.onGlossesChanged?.();
    if (!viewSettings.wordLensEnabled) return;
    if (!source || !canTokenizeSource(source)) return;
    // Same-language packs (e.g. en-en monolingual) are allowed; availability is
    // decided by the manifest — loadGlossIndex returns null when no pack exists.
    if (!hint) return;
    const index = await loadIndex(source);
    if (refreshGen.get(doc) !== myGen) return; // a newer refresh superseded us
    // Without a pack, only Learning words with a saved hint can be drawn.
    if (!index && !ctx.vocabulary?.learning.size) return;
    if (source === 'zh' && !isJiebaReady()) {
      void initJieba();
      return;
    }
    const zhVariant = glossChineseVariant(hintTag);
    if (zhVariant) {
      await initSimpleCC();
      if (refreshGen.get(doc) !== myGen) return;
    }
    const apply = () => {
      if (refreshGen.get(doc) !== myGen) return;
      const model = buildSectionTextModel(doc);
      const occ = planGlosses(model.text, index ?? NO_PACK, {
        sourceLang: source,
        rankCutoff: getRankCutoff(source, viewSettings.wordLensLevel),
        cutZh: source === 'zh' ? cutZh : undefined,
        monolingual: hint === source, // en-en: gloss is a build-formatted definition
        vocabulary: ctx.vocabulary,
        canRender: model.canRender,
      });
      if (zhVariant) for (const o of occ) o.gloss = runSimpleCC(o.gloss, zhVariant);
      if (occ.length) {
        keep(doc, () => applyGlosses(doc, model, occ));
        ctx.onGlossesChanged?.();
      }
      drawnWith.set(doc, {
        inputs: drawInputs(viewSettings, ctx),
        index,
        warichu: doc.querySelector('.warichu-head'),
        text: sectionText(doc),
      });
    };
    // The reader may have selected text while the pack loaded.
    whenSelectionClears(doc, () => {
      try {
        apply();
      } catch (err) {
        console.warn('[wordlens] refresh failed', err);
      }
    });
  } catch (err) {
    console.warn('[wordlens] refresh failed', err);
  }
};

// Latest deferred refresh per document; a newer one replaces it.
const pendingUntilClear = new WeakMap<Document, () => void>();

/**
 * Run `fn` now, or once the document's selection collapses. Re-rendering hints
 * unwraps the <ruby> around a hinted word, so doing it under a live selection
 * (marking a word in the dictionary popup) would collapse the selection and
 * close the popup the reader is using.
 */
const hasLiveSelection = (doc: Document) => {
  const sel = doc.getSelection();
  return !!sel && !sel.isCollapsed && sel.rangeCount > 0;
};

export const whenSelectionClears = (doc: Document, fn: () => void): void => {
  if (!hasLiveSelection(doc)) {
    pendingUntilClear.delete(doc);
    fn();
    return;
  }
  const waiting = pendingUntilClear.has(doc);
  pendingUntilClear.set(doc, fn);
  if (waiting) return;
  const onChange = () => {
    if (hasLiveSelection(doc)) return;
    doc.removeEventListener('selectionchange', onChange);
    const run = pendingUntilClear.get(doc);
    pendingUntilClear.delete(doc);
    run?.();
  };
  doc.addEventListener('selectionchange', onChange);
};
