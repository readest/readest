/**
 * Pluggable dictionary provider model.
 *
 * Built-in providers (Wiktionary, Wikipedia) and importable providers
 * (StarDict, MDict) all implement {@link DictionaryProvider}. The
 * {@link DictionaryPopup} renders one tab per enabled provider in user-defined
 * order; each provider writes lookup output into a per-tab container.
 */

export type DictionaryProviderKind =
  | 'builtin'
  | 'stardict'
  | 'mdict'
  | 'dict'
  | 'slob'
  | 'bgl'
  | 'plugin'
  | 'web';

export interface DictionaryLookupContext {
  /** Source language hint, e.g. book primary language code (`en`, `zh`). */
  lang?: string;
  /** Cancel signal for in-flight network/IO. */
  signal: AbortSignal;
  /** Tab pane to render into. Provider populates this; never touch `document` selectors. */
  container: HTMLElement;
  /** Reveal content written while an incremental lookup is still running. */
  onUpdate?(): void;
  /**
   * Called when the provider intercepts an in-popup link click and wants the
   * shell to navigate (push to per-tab history). Optional — providers without
   * cross-link navigation can ignore it.
   */
  onNavigate?(word: string): void;
  /**
   * Theme hint forwarded by the shell. Providers that inject styles into a
   * shadow root (MDict) use this to pick blend modes / overrides that match
   * the current app theme. Optional — defaults to light treatment.
   */
  isDarkMode?: boolean;
  /** Theme background color (e.g. `#ffffff`). Forwarded into shadow-scoped CSS. */
  bg?: string;
  /** Theme foreground color (e.g. `#1a1a1a`). Forwarded into shadow-scoped CSS. */
  fg?: string;
  /**
   * Play the entry's own pronunciation audio as soon as it renders, instead of
   * waiting for a tap on the speaker (#6265). Only providers that ship audio
   * inside the bundle (MDict + its companion `.mdd`) act on this.
   */
  autoPlayPronunciation?: boolean;
  /**
   * Where the looked-up text was selected in the book (#5544). Only the AI
   * context dictionary and the X-Ray read it; absent for words reached by
   * in-popup links.
   */
  selection?: DictionarySelectionContext;
}

export interface DictionarySelectionContext {
  /** Text right before the selection (its paragraph and the previous one). */
  before: string;
  /** Text right after the selection (its paragraph and the next one). */
  after: string;
  bookKey?: string;
  bookTitle?: string;
  bookAuthor?: string;
  /** Language to explain the selection in: the book's translation target. */
  targetLang?: string;
}

export type DictionaryLookupOutcome =
  | { ok: true; headword?: string; sourceLabel?: string }
  | { ok: false; reason: 'empty' | 'unsupported' | 'error'; message?: string };

export interface DictionaryProvider {
  /** Stable id, e.g. `builtin:wiktionary`, `stardict:abc123`, `mdict:xyz`. */
  id: string;
  kind: DictionaryProviderKind;
  /** Localized label shown in the tab strip. */
  label: string;
  /** Optional eager init (parse index/keylist). Called once on first activation. */
  init?(): Promise<void>;
  /** Look up a word; populate `ctx.container`; return outcome. */
  lookup(word: string, ctx: DictionaryLookupContext): Promise<DictionaryLookupOutcome>;
  /**
   * Headwords around where `word` is, or would be, in the index: for suggestions
   * when no dictionary has it, and in their order for the entries before and after
   * it (#9701). Only dictionaries with an index of their own have it.
   */
  headwordsNear?(word: string): Promise<string[]>;
  /** Release object URLs / caches. Called when the provider is removed or replaced. */
  dispose?(): void;
}

/**
 * Persisted metadata for an imported dictionary. The binary files live on disk
 * under {@link BaseDir} `'Dictionaries'`/<id>/; only this metadata syncs.
 */
export interface ImportedDictionary {
  id: string;
  kind: 'stardict' | 'mdict' | 'dict' | 'slob' | 'bgl' | 'plugin';
  /** Display name, derived from `.ifo` `bookname`, `.mdx` `Title`, slob `label`, BGL title, or DICT `00databaseshort`. */
  name: string;
  /**
   * Stable cross-device content-hash id derived from
   * `partialMD5(primary) + byteSize + sortedFilenames`. Used as the
   * `replica_id` for cross-device sync (see services/sync/adapters/dictionary.ts).
   * Optional for legacy imports written before this field existed; the
   * sync wiring treats absent contentId as "needs rehash before sync".
   */
  contentId?: string;
  /**
   * Reincarnation token (uuid) minted when the user re-imports a file
   * whose contentId matches a previously tombstoned replica row. Per
   * remove-wins semantics, a tombstone never disappears at the merge
   * level — clients interpret `reincarnation != null` as "alive again"
   * (the original tombstone stays as history). Set only on the
   * re-import after a delete. Also minted on explicit same-content live
   * re-import when the local cache has no token, because another device
   * may have tombstoned the server row while this device still sees the
   * entry as live.
   */
  reincarnation?: string;
  /** Subdirectory under `'Dictionaries'` containing this bundle's files. */
  bundleDir: string;
  /** Filenames inside `bundleDir`. The exact set varies by `kind`. */
  files: {
    // StarDict bundle.
    ifo?: string;
    idx?: string;
    dict?: string;
    syn?: string;
    /**
     * Pre-computed offsets sidecar for `.idx`. Generated at import time;
     * lets `StarDictReader.load` skip the full `.idx` scan. Optional —
     * existing imports without it fall back to the in-init scan path.
     */
    idxOffsets?: string;
    /** Same idea for `.syn`. */
    synOffsets?: string;
    // MDict bundle.
    mdx?: string;
    mdd?: string[];
    /**
     * Loose `.css` files imported alongside the `.mdx`/`.mdd` (matched by
     * stem at import time). Applied as scoped stylesheets inside the card's
     * shadow root at lookup time, in addition to any `<link
     * rel="stylesheet">` references resolved from the MDD bundle.
     */
    css?: string[];
    // DICT (dictd) bundle. `dict` above doubles as the body filename
    // (`name.dict` or `name.dict.dz`); `index` is the dictd `.index` file.
    index?: string;
    // Slob bundle: a single self-contained `.slob` file.
    slob?: string;
    // Babylon bundle: a single self-contained `.bgl` file.
    bgl?: string;
    // Bundled dictionary-plugin source archive. Derived SQLite indexes stay
    // device-local in the plugin control database and never sync here.
    pluginSource?: string;
  };
  /** Declarative format/source metadata for a bundled dictionary plugin. */
  plugin?: {
    recordVersion: 1;
    pluginId: string;
    formatId: string;
    sourceFormatVersion: number;
    indexVersion: number;
    source: {
      filename: string;
      byteSize: number;
      sha256: string;
    };
  };
  /** Source language code if known. */
  lang?: string;
  /** Wall-clock time of import (ms since epoch). */
  addedAt: number;
  /** Soft-delete marker; `undefined` while available. */
  deletedAt?: number;
  /**
   * True when metadata is present (e.g. synced from another device) but the
   * binary bundle is missing on this device. The settings UI surfaces a
   * "Re-import" affordance; the popup hides the provider.
   */
  unavailable?: boolean;
  /**
   * True when the bundle imports cleanly but the dictionary format is outside
   * v1 scope (e.g. multi-type StarDict, raw `.dict` instead of `.dict.dz`,
   * encrypted MDX). Provider returns `{ ok: false, reason: 'unsupported' }`.
   */
  unsupported?: boolean;
  /** Human-readable reason when `unsupported` is true. */
  unsupportedReason?: string;
}

/**
 * A web-search "provider" template — a URL with a `%WORD%` placeholder
 * (URL-encoded substitution at lookup time). Built-in templates (Google,
 * Urban Dictionary, Merriam-Webster) are hardcoded in the registry and
 * reference the IDs in {@link BUILTIN_WEB_SEARCH_IDS}; user-added templates
 * live in {@link DictionarySettings.webSearches} with IDs of the form
 * `web:<uniqueId>`.
 *
 * Web-search providers don't fetch upstream — the popup just renders an
 * "Open in [name]" link that opens the resolved URL externally. Iframe
 * embedding is blocked by every major dictionary site (X-Frame-Options).
 */
export interface WebSearchEntry {
  id: string;
  /** Display name shown in the tab strip and the settings list. */
  name: string;
  /** URL with `%WORD%` placeholder, e.g. `https://example.com/?q=%WORD%`. */
  urlTemplate: string;
  /** Soft-delete marker; only set on user-added entries. */
  deletedAt?: number;
}

export interface DictionarySettings {
  /** Provider id order shown in the popup tab strip. Includes builtin ids. */
  providerOrder: string[];
  /** Per-id enable flag. Builtins seeded `true`. */
  providerEnabled: Record<string, boolean>;
  /** Last-used tab id; `undefined` falls back to first enabled provider. */
  defaultProviderId?: string;
  /**
   * User-defined web search templates. Built-in templates (Google, Urban,
   * Merriam-Webster) are hardcoded in the registry and not stored here.
   */
  webSearches?: WebSearchEntry[];
  /**
   * Font-size multiplier for the dictionary popup content (independent of the
   * main reading view, #4443). `1` = the default sizes; larger values scale
   * every provider's rendered definition up. Drives the `--dict-font-scale`
   * CSS variable on the popup content root, which feeds the light-DOM
   * `font-size` rules and the MDict shadow `::part(dict-content)` rule alike.
   */
  fontScale?: number;
  /**
   * Play a looked-up word's pronunciation automatically instead of waiting for
   * a tap on the speaker icon (#6265). Off by default. Only dictionaries that
   * carry their own audio (MDict bundles with a companion `.mdd`) can honour
   * it; nothing is spoken when the entry has no recording.
   */
  autoPlayPronunciation?: boolean;
  /**
   * Save every word looked up in the dictionary popup to the vocabulary
   * builder with its sentence (#789). Unset means on.
   */
  saveLookupsToVocabulary?: boolean;
  /**
   * The dictionary whose entry Sync with Anki puts on the back of Readest's
   * cards (#7728). Unset: cards get no entry.
   */
  ankiEntryProviderId?: string;
  /** Use a full-screen native dictionary on iOS; unset keeps the compact presentation. */
  systemDictionaryFullscreen?: boolean;
  /**
   * Custom translator (OpenAI-compatible) the context dictionary asks
   * (#5544). Unset or stale ids fall back to the first available one.
   */
  contextTranslatorId?: string;
  /** X-Ray's service. Unset or stale ids ask the context dictionary's. */
  xrayTranslatorId?: string;
  /** The service that finds who says each quote. Unset or stale ids ask X-Ray's. */
  speakerTranslatorId?: string;
  /** 'default', 'custom', or the id of a saved Custom Translator prompt. */
  contextPromptId?: string;
  contextSystemPrompt?: string;
  /** Dictionary-only output cap. Zero means the provider's default. */
  contextMaxOutputTokens?: number;
  /** Read on into the X-Ray while reading. Off by default: it spends the user's tokens. */
  xrayAutoUpdate?: boolean;
  /** Let X-Ray send a failed request to another enabled AI service. */
  xrayFallback?: boolean;
  /** X-Ray's output cap, apart from the dictionary's. Zero means the provider's default. */
  xrayMaxOutputTokens?: number;
  /** Underline the names the X-Ray knows in the text; a tap opens their X-Ray (#8015). */
  xrayInline?: boolean;
}

/** Stable ids for the built-in providers. */
export const BUILTIN_PROVIDER_IDS = {
  wiktionary: 'builtin:wiktionary',
  wikipedia: 'builtin:wikipedia',
  /** AI explanation of the selection in its passage, via a custom LLM translator (#5544). */
  context: 'builtin:context',
  /** What the book has said about a name so far (#2709). */
  xray: 'builtin:xray',
  /**
   * "Sentinel" id for the OS-native dictionary (macOS Dictionary.app via the
   * `dict://` URL scheme; iOS `UIReferenceLibraryViewController`; Android
   * `ACTION_PROCESS_TEXT`). The provider has no `lookup`-time UI: when this
   * is the only enabled provider, the annotator's "Dictionary" button skips
   * the in-app popup entirely and hands the selection to the OS. The
   * settings UI enforces single-select between this id and any other
   * provider so the popup either always opens (no system) or never opens
   * (system only).
   */
  systemDictionary: 'builtin:system',
} as const;

export type BuiltinProviderId = (typeof BUILTIN_PROVIDER_IDS)[keyof typeof BUILTIN_PROVIDER_IDS];

/**
 * Stable ids for the built-in web-search templates. The `web:builtin:*`
 * prefix lets the registry recognize and dispatch them without a settings
 * lookup; user-added templates live in `settings.webSearches` with ids of
 * the form `web:<uniqueId>`.
 */
export const BUILTIN_WEB_SEARCH_IDS = {
  google: 'web:builtin:google',
  urban: 'web:builtin:urban',
  merriamWebster: 'web:builtin:merriam-webster',
  goodreads: 'web:builtin:goodreads',
} as const;

export type BuiltinWebSearchId =
  (typeof BUILTIN_WEB_SEARCH_IDS)[keyof typeof BUILTIN_WEB_SEARCH_IDS];
