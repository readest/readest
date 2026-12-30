'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  MdArrowBack,
  MdChevronLeft,
  MdChevronRight,
  MdClose,
  MdOutlinePushPin,
  MdSettings,
  MdVolumeUp,
} from 'react-icons/md';
import { LuLink, LuSearch } from 'react-icons/lu';
import clsx from 'clsx';
import dynamic from 'next/dynamic';

import { useTranslation } from '@/hooks/useTranslation';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { debounce } from '@/utils/debounce';
import { convertBlobUrlToDataUrl } from '@/libs/document';
import ModalPortal from '@/components/ModalPortal';
import SearchInput from '@/components/SearchInput';
import ImageViewer from '@/app/reader/components/ImageViewer';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { getEnabledProviders } from '@/services/dictionaries/registry';
import {
  chooseContextService,
  contextProvider,
  getAIService,
  getAIServices,
} from '@/services/dictionaries/providers/contextProvider';
import { xrayProvider } from '@/services/dictionaries/providers/xrayProvider';
import { useXRayStore } from '@/services/xray/xrayService';
import Select from '@/components/Select';
import { closestWords } from '@/services/dictionaries/closestWords';
import { cmpAsciiCI } from '@/services/dictionaries/findMatches';
import { buildLookupCandidates } from '@/services/dictionaries/lookupCandidates';
import { isTauriAppPlatform } from '@/services/environment';
import { openReadingLink } from '@/utils/open';
import { getOSPlatform } from '@/utils/misc';
import { getDirFromUILanguage } from '@/utils/rtl';
import { hasVisibleFocus } from '@/utils/tabFocus';
import { cancelWordPronounce, pronounceWord, warmWordAudio } from '@/services/tts/wordPronouncer';
import {
  getBuiltinWebSearch,
  substituteUrlTemplate,
} from '@/services/dictionaries/webSearchTemplates';
import type {
  DictionaryLookupOutcome,
  DictionaryProvider,
  DictionarySelectionContext,
  WebSearchEntry,
} from '@/services/dictionaries/types';
import { BUILTIN_PROVIDER_IDS } from '@/services/dictionaries/types';
import type { Insets } from '@/types/misc';
import type {
  VocabularyEntry,
  VocabularyOccurrence,
  VocabularyState,
} from '@/services/vocabulary/types';
import { EDGE_PUNCT, entryId, normalizeWordKey } from '@/services/vocabulary/entry';
import { groupMembers, groupParent, isBaseForm, relatedWord } from '@/services/vocabulary/groups';
import { useVocabularyStore } from '@/store/vocabularyStore';

const XRayStatus = dynamic(() => import('./XRayStatus'), { ssr: false });

const isTauri = isTauriAppPlatform();
const ZERO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * The `src` worth blowing up for a tapped entry image. MDX bodies ship an
 * illustration twice — a hidden full-resolution copy beside the `thumb` that is
 * actually laid out (OALD9's `<div class="ox-enlarge">`) — and zooming the
 * 100px thumb is no enlargement at all. Take the largest decoded twin.
 */
const fullResolutionSrc = (image: HTMLImageElement | null) => {
  if (!image) return null;
  const wrapper = image.closest('a') ?? image.parentElement;
  const twins = wrapper ? [...wrapper.querySelectorAll('img')] : [];
  const largest = twins.reduce((a, b) => (b.naturalWidth > a.naturalWidth ? b : a), image);
  return largest.getAttribute('src');
};

/**
 * Whether a tap on `target` opened a popup of the dictionary's own: something
 * its stylesheet shows only while a word is hovered or focused, as in
 * `.word:hover .popup { display: block }` or `.word:hover::after { content: … }`.
 */
const opensPopup = (target: Element) => {
  const root = target.getRootNode();
  if (!(root instanceof ShadowRoot)) return false;
  const isOpenedBy = (rule: CSSRule): boolean => {
    if (rule instanceof CSSMediaRule && !matchMedia(rule.media.mediaText).matches) return false;
    if (!(rule instanceof CSSStyleRule))
      return rule instanceof CSSGroupingRule && Array.from(rule.cssRules).some(isOpenedBy);
    const { display, visibility, opacity, content } = rule.style;
    if (!display && !visibility && !opacity && !content) return false;
    const shown = rule.selectorText;
    const atRest = shown.replace(
      /:(?:hover|focus|focus-within)(?![\w-])(?=[^\s>+~,]*(?:\s*[\s>+~]|::))/g,
      ':not(*)',
    );
    if (atRest === shown) return false;
    // ::before and ::after can't be queried, so look for the element they are in.
    const toElement = (selector: string) => selector.replace(/::(?:before|after)/g, ':is(*)');
    try {
      return Array.from(root.querySelectorAll(toElement(shown))).some(
        (el) => !el.matches(toElement(atRest)) && el.getClientRects().length > 0,
      );
    } catch {
      // Some selectors work only in a stylesheet, such as one with a namespace.
      return false;
    }
  };
  return Array.from(root.styleSheets).some((sheet) => Array.from(sheet.cssRules).some(isOpenedBy));
};

interface CardState {
  state: 'loading' | 'loaded' | 'empty' | 'unsupported' | 'error';
  loadKey: string;
  outcome?: DictionaryLookupOutcome;
  expanded: boolean;
  /**
   * Asking again with another AI translator (#7669): shows the skeleton but
   * stays `loaded`, so the footer picker keeps focus and the other cards keep
   * their auto-expand state.
   */
  refreshing?: boolean;
  /** Asked and not answered yet, though a streamed answer may already show. */
  pending?: boolean;
}

export interface UseDictionaryResultsArgs {
  word: string;
  lang?: string;
  /** Where `word` was selected in the book, for the AI context dictionary (#5544). */
  selection?: DictionarySelectionContext;
  /** Save the lookup to the vocabulary builder (#789); also enables the header chips. */
  capture?: VocabularyCapture;
  /** Ask the AI context dictionary alone, on or off in the list (#7497). */
  contextOnly?: boolean;
  /** Ask the X-Ray alone, on or off in the list. */
  xrayOnly?: boolean;
}

// The lookup Pin to Notebook hands over. A word reached through a link wasn't
// selected in the passage or sentence, so it goes without them, as the popup
// itself asks and saves it.
export const lookupToPin = (
  { word, lang, selection, capture, contextOnly, xrayOnly }: UseDictionaryResultsArgs,
  { canGoBack, currentWord }: Pick<DictionaryResultsState, 'canGoBack' | 'currentWord'>,
): UseDictionaryResultsArgs =>
  canGoBack
    ? { word: currentWord, lang, capture: capture && { lang: capture.lang }, contextOnly, xrayOnly }
    : { word, lang, selection, capture, contextOnly, xrayOnly };

export interface VocabularyCapture {
  /** Vocabulary language of the book (see `vocabularyLang`). */
  lang: string;
  /** The sentence to save; without it the lookup isn't recorded, only the chips show. */
  occurrence?: VocabularyOccurrence;
}

export interface DictionaryResultsState {
  currentWord: string;
  canGoBack: boolean;
  goBack: () => void;
  /** The search field is open in place of the title (#9701). */
  isSearching: boolean;
  /** Open the search field; unset where the X-Ray alone is asked. */
  startSearch?: () => void;
  /** Look another word up; Back returns from it. */
  search: (word: string) => void;
  visibleDefinitionProviders: DictionaryProvider[];
  /** Look up the entry before (-1) or after (1) this one in a dictionary's index. */
  stepEntry: (provider: DictionaryProvider, step: -1 | 1) => Promise<void>;
  /** The dictionaries that didn't have the word, while none is visible. */
  missedProviders: DictionaryProvider[];
  /** The closest headwords to a word that no imported dictionary has (#9701). */
  similarWords: string[];
  webSearchProviders: DictionaryProvider[];
  /** Whether the web-search section renders above the dictionaries one (#5083). */
  webSearchFirst: boolean;
  cards: Record<string, CardState>;
  setContainerRef: (id: string) => (el: HTMLDivElement | null) => void;
  handleContainerClick: (e: React.MouseEvent) => void;
  toggleExpanded: (id: string) => void;
  resolveWebSearchUrl: (id: string) => string | undefined;
  onWebSearchClickTauri: (e: React.MouseEvent<HTMLAnchorElement>, id: string) => void;
  noProvidersAtAll: boolean;
  /** The book the X-Ray alone was asked about. */
  xrayBookKey?: string;
  /** Ask the context dictionary card again with another AI translator (#7669). */
  setContextTranslator: (id: string) => void;
  /** Dictionary popup font-size multiplier (#4443); `1` = default sizes. */
  fontScale: number;
  /** Data URL of the entry image being shown full screen, or `null` (#6018). */
  zoomedImageSrc: string | null;
  closeZoomedImage: () => void;
  /** Whether the current word is being fetched/spoken by the TTS engine (#4876). */
  isSpeaking: boolean;
  /** Pronounce the current word via Edge TTS (falling back to platform speech). */
  speakWord: () => void;
  /** Vocabulary language for the header chips; unset hides them. */
  vocabularyLang?: string;
  manualVocabularyOccurrence?: VocabularyOccurrence;
}

/**
 * State + lookup orchestration shared by the desktop popup and the mobile
 * bottom sheet. Owns:
 *   - the in-component history stack (for in-content link navigation),
 *   - the per-provider lookup fan-out + abort wiring,
 *   - per-card expand/collapse with the ≤ 3-results auto-expand default,
 *   - external-link delegation (Tauri vs web target="_blank"),
 *   - web-search URL resolution.
 *
 * Both wrappers mount this hook and feed its return value into
 * {@link DictionaryResultsHeader} (sticky title + back + manage gear) and
 * {@link DictionaryResultsBody} (card stack + web-search rows).
 */
export function useDictionaryResults({
  word,
  lang,
  selection,
  capture,
  contextOnly,
  xrayOnly,
}: UseDictionaryResultsArgs): DictionaryResultsState {
  const { appService, envConfig } = useEnv();
  const { dictionaries, settings, saveCustomDictionaries } = useCustomDictionaryStore();
  const isDarkMode = useThemeStore((s) => s.isDarkMode);
  const themeCode = useThemeStore((s) => s.themeCode);
  // Speak the entry as soon as it renders, for dictionaries that carry their
  // own recordings (#6265). Providers without bundled audio ignore it.
  const autoPlayPronunciation = settings.autoPlayPronunciation ?? false;

  const computedProviders = contextOnly
    ? [contextProvider]
    : xrayOnly
      ? [xrayProvider]
      : getEnabledProviders({
          settings,
          dictionaries,
          fs: appService ?? undefined,
        });
  const providersSignature = computedProviders.map((p) => p.id).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const providers = useMemo<DictionaryProvider[]>(() => computedProviders, [providersSignature]);

  const definitionProviders = useMemo(() => providers.filter((p) => p.kind !== 'web'), [providers]);
  const webSearchProviders = useMemo(() => providers.filter((p) => p.kind === 'web'), [providers]);
  // Every provider looks the word up concurrently, but they all speak through
  // one shared <audio> element — arming more than one lets whichever resolves
  // its bytes last cut off the others, in an order nobody chose. Arm only the
  // highest-ranked dictionary that can carry recordings (#6265).
  const autoPlayProviderId = useMemo(
    () => definitionProviders.find((p) => p.kind === 'mdict')?.id,
    [definitionProviders],
  );
  // Web entries live in their own section, so `providerOrder` alone can't lift
  // one above the dictionary cards (#5083). Let the top-most enabled provider
  // decide which section leads. Derived from the full enabled list rather than
  // the visible one so the sections don't reshuffle as lookups settle.
  const webSearchFirst = providers[0]?.kind === 'web';

  const [isSearching, setIsSearching] = useState(false);
  const [historyStack, setHistoryStack] = useState<string[]>([word.trim()]);
  const currentWord = historyStack[historyStack.length - 1] ?? word.trim();
  // Some books have invisible soft hyphens inside most words; no dictionary does.
  const lookupWord = currentWord.replace(/\u00AD/g, '');
  // Compared by value: the reader republishes the same selection as a new
  // object (e.g. after shedding native handles), which must not restart the
  // lookups and re-send a paid AI request.
  const selectionKey = selection ? JSON.stringify(selection) : '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableSelection = useMemo(() => selection, [selectionKey]);
  // The passage only describes the selected word, not words reached through
  // in-popup links.
  const currentSelection = historyStack.length === 1 ? stableSelection : undefined;

  // Automatic capture: the word selected in the book, with its sentence.
  // Words reached through in-entry links have no sentence and aren't saved.
  // With saving off, a word marked Learning or Mastered still keeps the
  // sentences it is looked up in (#7691). A name looked up in the X-Ray is
  // saved only once marked, as with saving off (#8257).
  const saveLookups = settings.saveLookupsToVocabulary !== false && !xrayOnly;
  useEffect(() => {
    // No sentence means a re-lookup (from the vocabulary window): chips only.
    if (!capture?.occurrence) return;
    const vocabulary = useVocabularyStore.getState();
    if (!saveLookups && !vocabulary.isMarked(word, capture.lang)) return;
    vocabulary.recordLookup({
      word,
      lang: capture.lang,
      occurrence: capture.occurrence,
    });
    // Keyed on the occurrence's book and sentence rather than the capture
    // object, so a new sentence for the same word is saved too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    word,
    capture?.lang,
    capture?.occurrence?.bookHash,
    capture?.occurrence?.sentence,
    saveLookups,
  ]);

  // Reset the history when the host reopens with a new word from outside
  // (selection change in the reader). A double-click selection can carry
  // trailing whitespace, so trim before seeding.
  useEffect(() => {
    setHistoryStack([word.trim()]);
    setIsSearching(false);
  }, [word]);

  const [cards, setCards] = useState<Record<string, CardState>>({});
  // Cards the user has manually toggled. The auto-expand reconciliation
  // (≤ 3 results → default expanded) only writes to cards NOT in this set.
  // A ref, not state: a tap can land while an auto-expand pass is still
  // pending, and that pass must see the tap or it re-expands the card.
  const manuallyToggled = useRef<Record<string, boolean>>({});

  const containerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const setContainerRef = useCallback(
    (id: string) => (el: HTMLDivElement | null) => {
      if (el) containerRefs.current.set(id, el);
      else containerRefs.current.delete(id);
    },
    [],
  );

  // A word typed in the search field, reached through a link in an entry or
  // chosen from the similar ones: Back returns from it, and it goes without the
  // passage and isn't saved.
  const pushWord = useCallback((next: string) => {
    setIsSearching(false);
    const trimmed = next.trim();
    if (!trimmed) return;
    setHistoryStack((prev) => {
      if (prev[prev.length - 1] === trimmed) return prev;
      return [...prev, trimmed];
    });
  }, []);
  const startSearch = useCallback(() => setIsSearching(true), []);

  const goBack = useCallback(() => {
    if (isSearching) setIsSearching(false);
    else setHistoryStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  }, [isSearching]);

  // Pronounce the current headword (#4876). `isSpeaking` covers both the
  // Edge fetch and playback so the header button can show one active state.
  const [isSpeaking, setIsSpeaking] = useState(false);
  const langCode = typeof lang === 'string' ? lang : Array.isArray(lang) ? lang[0] : undefined;
  // The X-Ray alone looks again when the book's X-Ray grows.
  const xrayRevision = useXRayStore((s) => (xrayOnly ? s.revision : 0));
  const loadKey = `${currentWord}::${langCode || ''}::${xrayRevision}`;
  const speakWord = useCallback(() => {
    // Warm the audio context synchronously inside the click gesture; the
    // synth/play happens after a network await, outside the gesture window.
    warmWordAudio();
    setIsSpeaking(true);
    void pronounceWord(lookupWord, langCode, { appService }, (status) => {
      if (status !== 'playing') setIsSpeaking(false);
    });
  }, [lookupWord, langCode, appService]);

  // Stop any in-flight pronunciation when the word changes (in-content
  // navigation / reopen) or the popup unmounts.
  useEffect(() => {
    return () => cancelWordPronounce();
  }, []);
  useEffect(() => {
    cancelWordPronounce();
    setIsSpeaking(false);
  }, [currentWord]);

  const toggleExpanded = useCallback((id: string) => {
    setCards((prev) => {
      const old = prev[id];
      if (!old) return prev;
      return { ...prev, [id]: { ...old, expanded: !old.expanded } };
    });
    manuallyToggled.current[id] = true;
  }, []);

  // Reset manual-toggle tracking when the looked-up word changes — the
  // auto-expand decision should re-evaluate against the new result count.
  useEffect(() => {
    manuallyToggled.current = {};
  }, [currentWord]);

  // Auto-expand decision: when ≤ 3 providers have settled with results,
  // default-expand all of them. With > 3, default-collapse. User toggles
  // are sticky (tracked in `manuallyToggled`).
  useEffect(() => {
    const loadedIds = Object.entries(cards)
      .filter(([, c]) => c.state === 'loaded')
      .map(([id]) => id);
    if (loadedIds.length === 0) return;
    const shouldExpand = loadedIds.length <= 3;
    setCards((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of loadedIds) {
        if (manuallyToggled.current[id]) continue;
        const c = prev[id];
        if (!c) continue;
        if (c.expanded !== shouldExpand) {
          next[id] = { ...c, expanded: shouldExpand };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [cards]);

  const [zoomedImageSrc, setZoomedImageSrc] = useState<string | null>(null);
  // Reading the image out of the entry is async, so a second tap (or a close)
  // while the first is still decoding must win. Only the newest request paints.
  const zoomRequestRef = useRef(0);
  const closeZoomedImage = useCallback(() => {
    zoomRequestRef.current += 1;
    setZoomedImageSrc(null);
  }, []);

  // Click delegation inside provider-rendered DOM. MDict entries render in a
  // shadow root, where `e.target` is retargeted to the host — only the composed
  // path names the element that was actually clicked.
  const handleContainerClick = useCallback((e: React.MouseEvent) => {
    if (e.defaultPrevented) return;
    let image: HTMLImageElement | null = null;
    let anchor: HTMLAnchorElement | null = null;
    for (const node of e.nativeEvent.composedPath()) {
      if (node === e.currentTarget) break;
      if (!(node instanceof Element)) continue;
      if (!image && node.tagName === 'IMG') image = node as HTMLImageElement;
      // Only a real link claims the tap: MDX bodies wrap illustrations in
      // hrefless anchors (OALD9 uses `<a class="topic no-href">`), which are
      // markup, not navigation.
      if (!anchor && node.tagName === 'A' && node.hasAttribute('href')) {
        anchor = node as HTMLAnchorElement;
      }
    }

    // Tap an illustration to blow it up, as in the book itself (#6018). An
    // image wrapped in a link belongs to the link.
    const imageSrc = anchor ? null : fullResolutionSrc(image);
    if (imageSrc) {
      e.preventDefault();
      const request = ++zoomRequestRef.current;
      void convertBlobUrlToDataUrl(imageSrc)
        .then((src) => {
          if (zoomRequestRef.current === request) setZoomedImageSrc(src);
        })
        .catch((err) => {
          console.warn('Failed to load dictionary image', imageSrc, err);
        });
      return;
    }

    // External links: on Tauri we route http(s) anchors through the opener
    // because target="_blank" doesn't work; on web the anchor handles it.
    if (!isTauri || !anchor) return;
    const rawHref = anchor.getAttribute('href');
    if (!rawHref || !/^https?:\/\//i.test(rawHref)) return;
    e.preventDefault();
    openReadingLink(rawHref);
  }, []);

  // One in-flight lookup per provider; a new lookup for a provider aborts its
  // previous one.
  const controllersRef = useRef(new Map<string, AbortController>());
  const lookupProvider = useCallback(
    (provider: DictionaryProvider) => {
      controllersRef.current.get(provider.id)?.abort();
      const controller = new AbortController();
      controllersRef.current.set(provider.id, controller);

      const run = async () => {
        let outcome: DictionaryLookupOutcome;
        try {
          if (provider.init) await provider.init();
          const container = containerRefs.current.get(provider.id);
          if (!container) {
            outcome = { ok: false, reason: 'error', message: 'no container' };
          } else {
            // Try case/Unicode variants, lemmas, then accent-folded
            // fallbacks across providers, keeping the first hit.
            outcome = { ok: false, reason: 'empty' };
            for (const candidate of buildLookupCandidates(lookupWord, langCode)) {
              container.replaceChildren();
              outcome = await provider.lookup(candidate, {
                lang: langCode,
                signal: controller.signal,
                container,
                onNavigate: pushWord,
                isDarkMode,
                bg: themeCode.bg,
                fg: themeCode.fg,
                autoPlayPronunciation: autoPlayPronunciation && provider.id === autoPlayProviderId,
                selection: currentSelection,
                onUpdate: () => {
                  if (controller.signal.aborted) return;
                  setCards((prev) => {
                    const old = prev[provider.id];
                    if (!old || old.loadKey !== loadKey) return prev;
                    if (old.state !== 'loading' && !old.refreshing) return prev;
                    return {
                      ...prev,
                      [provider.id]: { ...old, state: 'loaded', refreshing: false },
                    };
                  });
                },
              });
              if (controller.signal.aborted) return;
              if (outcome.ok || outcome.reason !== 'empty') break;
            }
          }
        } catch (err) {
          outcome = {
            ok: false,
            reason: 'error',
            message: err instanceof Error ? err.message : String(err),
          };
        }
        if (controller.signal.aborted) return;
        const state = outcome.ok
          ? 'loaded'
          : outcome.reason === 'empty'
            ? 'empty'
            : outcome.reason === 'unsupported'
              ? 'unsupported'
              : 'error';
        setCards((prev) => {
          const old = prev[provider.id];
          if (!old || old.loadKey !== loadKey) return prev;
          return {
            ...prev,
            [provider.id]: { ...old, state, outcome, refreshing: false, pending: false },
          };
        });
      };
      void run();
    },
    [
      loadKey,
      lookupWord,
      langCode,
      pushWord,
      isDarkMode,
      themeCode.bg,
      themeCode.fg,
      autoPlayPronunciation,
      autoPlayProviderId,
      currentSelection,
    ],
  );

  // Lookup orchestration: fan out across all definition providers in
  // parallel whenever currentWord (or the provider list) changes.
  useEffect(() => {
    if (!definitionProviders.length) return;

    setCards(() => {
      const next: Record<string, CardState> = {};
      for (const provider of definitionProviders) {
        next[provider.id] = {
          state: 'loading',
          loadKey,
          outcome: undefined,
          expanded: false,
          pending: true,
        };
      }
      return next;
    });
    definitionProviders.forEach(lookupProvider);

    const controllers = controllersRef.current;
    return () => controllers.forEach((c) => c.abort());
  }, [definitionProviders, lookupProvider]);

  // Switching the AI translator re-asks the context dictionary card only.
  const setContextTranslator = useCallback(
    (id: string) => {
      chooseContextService(id);
      void saveCustomDictionaries(envConfig);
      const provider = definitionProviders.find((p) => p.id === BUILTIN_PROVIDER_IDS.context);
      if (!provider) return;
      setCards((prev) => {
        const old = prev[provider.id];
        if (!old) return prev;
        return { ...prev, [provider.id]: { ...old, refreshing: true, pending: true } };
      });
      lookupProvider(provider);
    },
    [definitionProviders, lookupProvider, envConfig],
  );

  // Visible cards = providers that are still loading or finished with a
  // result. Empty/unsupported/error cards are removed entirely.
  const visibleDefinitionProviders = definitionProviders.filter((p) => {
    const card = cards[p.id];
    if (!card) return true;
    // A new query must remount containers hidden by the previous empty result
    // before the lookup effect asks providers to render into them.
    return card.loadKey !== loadKey || card.state === 'loading' || card.state === 'loaded';
  });

  const missedProviders = visibleDefinitionProviders.length > 0 ? [] : definitionProviders;

  const [similarWords, setSimilarWords] = useState<string[]>([]);
  // They come from the imported dictionaries, so a miss in those is enough: the
  // built-in ones have nearly every word.
  const importedMissed = visibleDefinitionProviders.every((p) => p.id.startsWith('builtin:'));
  useEffect(() => {
    setSimilarWords([]);
    // The punctuation of a selection would lead to another part of the index.
    const wanted = lookupWord.replace(EDGE_PUNCT, '');
    if (!importedMissed || !wanted) return;
    let stale = false;
    const searched = definitionProviders.filter((p) => cards[p.id]?.state === 'empty');
    void Promise.allSettled(searched.map((p) => p.headwordsNear?.(wanted))).then((results) => {
      if (stale) return;
      const near = results.flatMap((r) => (r.status === 'fulfilled' ? (r.value ?? []) : []));
      setSimilarWords(closestWords(wanted, near));
    });
    return () => {
      stale = true;
    };
    // The cards of the imported ones have settled by then, so `cards` needs no watching.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importedMissed, definitionProviders, lookupWord]);

  const latestWord = useRef(lookupWord);
  useEffect(() => {
    latestWord.current = lookupWord;
  }, [lookupWord]);
  const stepEntry = async (provider: DictionaryProvider, step: -1 | 1) => {
    const outcome = cards[provider.id]?.outcome;
    // MDict shows the spellings of a word apart, the others show them together.
    const isSameEntry = (a: string, b: string) =>
      a === b || (provider.kind !== 'mdict' && cmpAsciiCI(a, b) === 0);
    // The word goes first: it can be a form that leads to another entry, and
    // starting from that entry again would never get past the form.
    for (const from of [lookupWord, outcome?.ok ? outcome.headword : undefined]) {
      if (!from) continue;
      const near = (await provider.headwordsNear?.(from)) ?? [];
      if (!near.includes(from)) continue;
      let i = step < 0 ? near.indexOf(from) : near.lastIndexOf(from);
      while (near[i] !== undefined && isSameEntry(near[i]!, from)) i += step;
      // The reader may have gone to another word meanwhile.
      if (near[i] && latestWord.current === lookupWord) pushWord(near[i]!);
      return;
    }
  };

  const resolveWebSearchUrl = useCallback(
    (id: string): string | undefined => {
      if (id.startsWith('web:builtin:')) {
        const tpl = getBuiltinWebSearch(id);
        return tpl ? substituteUrlTemplate(tpl.urlTemplate, lookupWord) : undefined;
      }
      const list: WebSearchEntry[] = settings.webSearches ?? [];
      const tpl = list.find((t) => t.id === id);
      if (!tpl || tpl.deletedAt) return undefined;
      return substituteUrlTemplate(tpl.urlTemplate, lookupWord);
    },
    [lookupWord, settings.webSearches],
  );

  const onWebSearchClickTauri = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
      if (!isTauri) return;
      e.preventDefault();
      const url = resolveWebSearchUrl(id);
      if (!url) return;
      openReadingLink(url);
    },
    [resolveWebSearchUrl],
  );

  const canGoBack = historyStack.length > 1;
  const noProvidersAtAll = providers.length === 0;

  return {
    currentWord,
    canGoBack,
    goBack,
    isSearching,
    startSearch: xrayOnly ? undefined : startSearch,
    search: pushWord,
    stepEntry,
    visibleDefinitionProviders,
    missedProviders,
    similarWords,
    webSearchProviders,
    webSearchFirst,
    cards,
    setContainerRef,
    handleContainerClick,
    toggleExpanded,
    resolveWebSearchUrl,
    onWebSearchClickTauri,
    noProvidersAtAll,
    xrayBookKey: xrayOnly ? selection?.bookKey : undefined,
    setContextTranslator,
    fontScale: settings.fontScale ?? 1,
    zoomedImageSrc,
    closeZoomedImage,
    isSpeaking,
    speakWord,
    vocabularyLang: capture?.lang,
    manualVocabularyOccurrence:
      !saveLookups && historyStack.length === 1 ? capture?.occurrence : undefined,
  };
}

interface DictionaryResultsHeaderProps {
  headerClassName?: string;
  currentWord: string;
  canGoBack: boolean;
  goBack: () => void;
  /** Shows the search field for `onSearch` in place of the title. */
  isSearching?: boolean;
  /** Opens the search field; omit to hide its button. */
  onStartSearch?: () => void;
  onSearch?: (word: string) => void;
  onManage?: () => void;
  /** Move the lookup into the Notebook's Dictionary tab (#7730); omit to hide the pin. */
  onPin?: () => void;
  /** Pronounce the current word (#4876); omit to hide the speaker button. */
  onSpeak?: () => void;
  /** Whether pronunciation is in progress, for the active button state. */
  speaking?: boolean;
  /** Shows the Learning / Mastered chips for `currentWord` in this language. */
  vocabularyLang?: string;
  manualVocabularyOccurrence?: VocabularyOccurrence;
  /** Pointer handlers that make the title row a handle for moving the popup (#7713). */
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
  /** Direction of where it sits: the Notebook panel's when docked, else the UI's. */
  dir?: 'ltr' | 'rtl';
}

export const VocabularyChips: React.FC<{
  word: string;
  lang: string;
  occurrence?: VocabularyOccurrence;
}> = ({ word, lang, occurrence }) => {
  const _ = useTranslation();
  const id = entryId(lang, normalizeWordKey(word));
  const state = useVocabularyStore((s) => {
    const e = s.entries[id];
    return e && !e.deletedAt ? e.state : 'none';
  });
  const toggle = (target: VocabularyState) => {
    const store = useVocabularyStore.getState();
    const next = state === target ? 'none' : target;
    if (next !== 'none' && occurrence) store.recordLookup({ word, lang, occurrence });
    store.setState(store.ensureEntry(word, lang), next);
  };
  const chips: { state: VocabularyState; label: string }[] = [
    { state: 'learning', label: _('Learning') },
    { state: 'mastered', label: _('Mastered') },
  ];
  return (
    <div className='flex justify-center gap-2 pb-1'>
      {chips.map((chip) => {
        const active = state === chip.state;
        return (
          <button
            key={chip.state}
            type='button'
            aria-pressed={active}
            onClick={() => toggle(chip.state)}
            className={clsx(
              'min-h-8 rounded-full border px-3 text-xs',
              'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-base-content/15',
              active
                ? 'btn-contrast'
                : 'eink-bordered border-base-content/20 text-base-content/70 not-eink:hover:bg-base-200/60',
            )}
          >
            {chip.label}
          </button>
        );
      })}
    </div>
  );
};

const fieldButtonClassName =
  'eink-bordered touch-target not-eink:bg-base-content/10 not-eink:hover:bg-base-content/15 flex h-8 max-w-[60%] shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold';

/**
 * The Word Lens hint for a Learning word, typed while its definition is in
 * view (#7325). Saves on Enter, on blur, and when the popup closes mid-edit.
 * When another form of the word is saved, the field shows that form's hint and
 * a button to share it as a group (#8089).
 */
const LearningHintField: React.FC<{ word: string; lang: string }> = ({ word, lang }) => {
  const _ = useTranslation();
  const id = entryId(lang, normalizeWordKey(word));
  const learning = useVocabularyStore((s) => {
    const e = s.entries[id];
    return !!e && !e.deletedAt && e.state === 'learning';
  });
  const entries = useVocabularyStore((s) => s.entries);
  const parent = entries[id] && groupParent(entries, entries[id]);
  const [others, related] = useMemo(() => {
    const entry = entries[id];
    if (!learning || !entry) return [[]];
    const others = groupMembers(entries, entry).filter((e) => e.id !== id);
    const match = others.length ? undefined : relatedWord(entries, entry);
    return [others, match && groupParent(entries, match)];
  }, [entries, id, learning]);
  const savedHint = parent?.hint ?? '';
  const [value, setValue] = useState(savedHint);
  // What the reader typed and hasn't saved yet; null until they type, so a
  // hint synced in meanwhile isn't overwritten by the stale field.
  const editRef = useRef<string | null>(null);
  // An untouched field follows the saved hint; typing keeps the reader's text.
  useEffect(() => {
    if (editRef.current === null) setValue(savedHint);
  }, [savedHint]);

  const save = useCallback(() => {
    const typed = editRef.current;
    editRef.current = null;
    const store = useVocabularyStore.getState();
    const entry = store.entries[id];
    const target = entry && groupParent(store.entries, entry);
    if (typed === null || !target) return;
    // The first hint of a group is typed in any of its words. One it already
    // has stays, also when a sync grouped the word while the reader typed.
    if (target.id !== id && target.hint) return;
    if (typed.trim() !== (target.hint ?? '')) store.setHint(target.id, typed);
  }, [id]);
  useEffect(() => (learning ? save : undefined), [learning, save]);

  if (!learning) return null;

  const child = parent && parent.id !== id;
  const own = value.trim();
  // Only a hint both words can share: joining never replaces the reader's own.
  const offer = related && (!own || !related.hint || own === related.hint) ? related : undefined;
  const join = (group: VocabularyEntry) => {
    // A tap can leave the field focused, with what was typed not saved yet.
    save();
    const store = useVocabularyStore.getState();
    store.groupWith(id, group.id);
    if (isBaseForm(store.entries[id]!, group)) store.promote(id);
  };
  // The word to name on the tag; a parent of several shows their number.
  const partner = child ? parent : others.length === 1 ? others[0] : undefined;
  const readOnly = child && !!savedHint;
  return (
    <div className='px-4 pt-1 pb-2'>
      <div
        className={clsx(
          'eink-bordered flex h-10 items-center gap-2 rounded-lg border ps-3 pe-1',
          'has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-base-content/15',
          readOnly
            ? 'not-eink:bg-base-content/5 border-transparent'
            : 'bg-base-100 border-base-content/20',
        )}
      >
        <input
          aria-label={_('Hint')}
          value={readOnly ? savedHint : value}
          maxLength={80}
          readOnly={readOnly}
          onChange={(e) => {
            setValue(e.target.value);
            editRef.current = e.target.value;
          }}
          onBlur={save}
          onKeyDown={(e) => {
            // keyCode 229: WebKit's Enter that confirms an IME composition.
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) save();
          }}
          placeholder={offer?.hint || _('Short hint shown above the word')}
          className='min-w-0 flex-1 bg-transparent text-sm text-ellipsis focus:outline-hidden'
        />
        {offer && (
          <button type='button' onClick={() => join(offer)} className={fieldButtonClassName}>
            <span className='truncate'>{_('Group with {{word}}', { word: offer.word })}</span>
          </button>
        )}
        {partner && (
          <button
            type='button'
            aria-label={`${partner.word}: ${_('Ungroup')}`}
            title={_('Ungroup')}
            onClick={() => useVocabularyStore.getState().ungroup(id)}
            className={fieldButtonClassName}
          >
            <LuLink aria-hidden='true' className='size-3.5 shrink-0' />
            <bdi className='truncate'>{partner.word}</bdi>
            <MdClose aria-hidden='true' className='size-3.5 shrink-0' />
          </button>
        )}
        {others.length > 1 && !child && (
          <span className='not-eink:opacity-60 shrink-0 pe-2 text-xs'>
            {_('Variants: {{number}}', { number: others.length })}
          </span>
        )}
      </div>
    </div>
  );
};

/** Looks up a word without selecting it in the book (#9701). */
export const DictionarySearchField: React.FC<{
  /** What to start from, selected so that typing replaces it. */
  word?: string;
  autoFocus?: boolean;
  onSearch: (word: string) => void;
}> = ({ word = '', autoFocus, onSearch }) => {
  const _ = useTranslation();
  const [query, setQuery] = useState(word);
  return (
    <form
      className='w-full'
      onSubmit={(e) => {
        e.preventDefault();
        if (query.trim()) onSearch(query);
      }}
    >
      <SearchInput
        className='input input-sm eink-bordered border-base-content/20 flex h-7 w-full items-center gap-2'
        icon={<LuSearch aria-hidden='true' className='size-4 shrink-0' />}
        value={query}
        onChange={setQuery}
        onFocus={(e) => e.target.select()}
        autoFocus={autoFocus}
        enterKeyHint='search'
        placeholder={_('Search')}
        aria-label={_('Search')}
      />
    </form>
  );
};

export const DictionaryResultsHeader: React.FC<DictionaryResultsHeaderProps> = ({
  headerClassName,
  currentWord,
  canGoBack,
  goBack,
  isSearching,
  onStartSearch,
  onSearch,
  onManage,
  onPin,
  onSpeak,
  speaking,
  vocabularyLang,
  manualVocabularyOccurrence,
  dragHandleProps,
  dir,
}) => {
  const _ = useTranslation();
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const openedFromKeyboard = useRef(false);
  // The field takes the focus with it when it closes. It goes back to the button,
  // unless a click opened the field: Space turns the page again then.
  useEffect(() => {
    if (isSearching || !openedFromKeyboard.current) return;
    openedFromKeyboard.current = false;
    if (document.activeElement === document.body) searchButtonRef.current?.focus();
  }, [isSearching]);
  // `rtl:` would also match under `<html dir=rtl>` or an RTL book's panel.
  const mirror = (dir ?? getDirFromUILanguage()) === 'rtl';
  const slotClassName = 'flex h-8 w-8 items-center justify-center';
  const iconButtonClassName =
    'btn btn-ghost btn-square btn-xs text-base-content/60 hover:text-base-content not-eink:hover:bg-base-200/60';
  return (
    <div className={clsx('w-full', headerClassName)}>
      <div
        {...dragHandleProps}
        className={clsx(
          'flex h-8 w-full items-center justify-between px-2',
          dragHandleProps && 'cursor-move touch-none select-none',
        )}
      >
        {/* As wide as the end side, so the word stays centered. */}
        <div className={clsx('flex', onPin ? 'w-16' : 'w-8')}>
          <div className={slotClassName}>
            {canGoBack || isSearching ? (
              <button
                type='button'
                aria-label={_('Back')}
                onClick={goBack}
                className='btn btn-ghost btn-circle h-8 min-h-8 w-8'
              >
                <MdArrowBack size={20} className={mirror ? '-scale-x-100' : undefined} />
              </button>
            ) : null}
          </div>
        </div>
        <div className='flex min-w-0 flex-1 items-center justify-center gap-1'>
          {isSearching && onSearch ? (
            <DictionarySearchField word={currentWord} autoFocus onSearch={onSearch} />
          ) : (
            <>
              {onSpeak ? (
                <button
                  type='button'
                  aria-label={_('Speak')}
                  title={_('Speak')}
                  aria-pressed={!!speaking}
                  onClick={onSpeak}
                  className={clsx(
                    'btn btn-ghost btn-square btn-xs shrink-0',
                    speaking
                      ? 'text-base-content not-eink:animate-pulse'
                      : 'text-base-content/60 hover:text-base-content not-eink:hover:bg-base-200/60',
                  )}
                >
                  <MdVolumeUp size={18} />
                </button>
              ) : null}
              <span data-testid='dict-title' className='line-clamp-1 min-w-0 font-bold'>
                {currentWord}
              </span>
              {onStartSearch ? (
                <button
                  ref={searchButtonRef}
                  type='button'
                  aria-label={_('Search')}
                  title={_('Search')}
                  onClick={(e) => {
                    openedFromKeyboard.current = hasVisibleFocus(e.currentTarget);
                    onStartSearch();
                  }}
                  className={clsx(iconButtonClassName, 'shrink-0')}
                >
                  <LuSearch size={16} />
                </button>
              ) : null}
            </>
          )}
        </div>
        <div className='flex'>
          {onPin ? (
            <div className={slotClassName}>
              <button
                type='button'
                aria-label={_('Pin to Notebook')}
                title={_('Pin to Notebook')}
                onClick={onPin}
                className={iconButtonClassName}
              >
                <MdOutlinePushPin size={16} />
              </button>
            </div>
          ) : null}
          <div className={slotClassName}>
            {onManage ? (
              <button
                type='button'
                aria-label={_('Manage Dictionaries')}
                title={_('Manage Dictionaries')}
                onClick={onManage}
                className={iconButtonClassName}
              >
                <MdSettings size={16} />
              </button>
            ) : null}
          </div>
        </div>
      </div>
      {vocabularyLang && normalizeWordKey(currentWord) ? (
        <>
          <VocabularyChips
            word={currentWord}
            lang={vocabularyLang}
            occurrence={manualVocabularyOccurrence}
          />
          <LearningHintField key={currentWord} word={currentWord} lang={vocabularyLang} />
        </>
      ) : null}
    </div>
  );
};

interface DictionaryResultsBodyProps extends DictionaryResultsState {
  /** In the Notebook a tap only unfolds a card: one that clears a selection
   * must not fold it and lose the place (#7788). */
  keepOpenOnTap?: boolean;
  /** Direction of where it sits: the Notebook panel's when docked, else the UI's. */
  dir?: 'ltr' | 'rtl';
}

/** The words selected in an entry in `body`: one line, short enough to look up. */
const selectedWords = (body: HTMLElement | null): string => {
  const selection = document.getSelection();
  // Firefox points inside the shadow root of an MDict entry, the others at its host.
  const root = selection?.anchorNode?.getRootNode();
  const node = root instanceof ShadowRoot ? root.host : selection?.anchorNode;
  const element = node instanceof Element ? node : node?.parentElement;
  if (!body?.contains(element ?? null) || !element?.closest('[data-dict-content]')) return '';
  return (
    selection
      ?.toString()
      .trim()
      .match(/^.{1,60}$/)?.[0] ?? ''
  );
};

export const DictionaryResultsBody: React.FC<DictionaryResultsBodyProps> = ({
  visibleDefinitionProviders,
  missedProviders,
  similarWords,
  startSearch,
  search,
  stepEntry,
  canGoBack,
  webSearchProviders,
  webSearchFirst,
  cards,
  setContainerRef,
  handleContainerClick,
  toggleExpanded,
  resolveWebSearchUrl,
  onWebSearchClickTauri,
  noProvidersAtAll,
  xrayBookKey,
  currentWord,
  setContextTranslator,
  fontScale,
  zoomedImageSrc,
  closeZoomedImage,
  keepOpenOnTap = false,
  dir,
}) => {
  const _ = useTranslation();
  const mirror = (dir ?? getDirFromUILanguage()) === 'rtl';
  const safeAreaInsets = useThemeStore((s) => s.safeAreaInsets);
  const aiServices = getAIServices();
  const similarWordsId = useId();

  // A long press or a double click selects a word. The delay also keeps the
  // button there for a tap on it that clears the selection first.
  const bodyRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState('');
  useEffect(() => {
    const update = debounce(() => setSelected(selectedWords(bodyRef.current)), 250);
    document.addEventListener('selectionchange', update);
    return () => {
      update.cancel();
      document.removeEventListener('selectionchange', update);
    };
  }, []);

  // `first:pt-2` keeps the leading section's tighter top padding whichever of
  // the two comes first.
  const sectionClassName = 'px-4 pt-4 first:pt-2';

  // A section of its own, so it stays in place (and keeps the focus) when a
  // built-in dictionary still loading above turns out not to have the word.
  const similarWordsSection = similarWords.length > 0 && (
    <section className={clsx(sectionClassName, 'text-sm')}>
      <h4 id={similarWordsId} className='mb-2'>
        {_('Similar words')}
      </h4>
      <ul aria-labelledby={similarWordsId} className='flex flex-wrap gap-2'>
        {similarWords.map((word) => (
          <li key={word}>
            <button
              type='button'
              dir='auto'
              onClick={() => search(word)}
              className='eink-bordered border-base-content/20 not-eink:hover:bg-base-200/60 focus-visible:ring-base-content/15 min-h-8 rounded-full border px-3 focus-visible:outline-hidden focus-visible:ring-2'
            >
              {word}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

  const definitionsSection = visibleDefinitionProviders.length > 0 && (
    <section className={sectionClassName}>
      <h3 className='not-eink:opacity-60 mb-2 text-xs font-medium uppercase tracking-wide'>
        {_('Dictionaries')}
      </h3>
      <ul className='flex flex-col gap-3'>
        {visibleDefinitionProviders.map((p) => {
          const card = cards[p.id];
          const isLoading = !card || card.state === 'loading';
          const showSkeleton = isLoading || !!card.refreshing;
          const expanded = card?.expanded ?? false;
          const sourceLabel =
            card?.outcome?.ok && card.outcome.sourceLabel ? card.outcome.sourceLabel : _(p.label);
          return (
            <li key={p.id}>
              <div
                data-testid='dict-card'
                role='button'
                tabIndex={0}
                aria-expanded={expanded}
                onClick={(e) => {
                  if (keepOpenOnTap && expanded) return;
                  // Releasing a drag that selected text isn't a tap (#7731). A
                  // double click still toggles twice, as before.
                  // `isCollapsed` is true for a selection inside an MDict's shadow root.
                  if (e.detail < 2 && document.getSelection()?.toString()) return;
                  const path = e.nativeEvent.composedPath();
                  for (const node of path) {
                    if (node === e.currentTarget) break;
                    if (node instanceof Element) {
                      const tag = node.tagName;
                      if (tag === 'A' || tag === 'BUTTON' || tag === 'IMG' || tag === 'SELECT')
                        return;
                      // Folding the card would hide what this tap just opened.
                      if (expanded && (tag === 'SUMMARY' || tag === 'INPUT')) return;
                      // A tap on a label is followed by one on its input.
                      if (
                        node instanceof HTMLLabelElement &&
                        node.control &&
                        node.control !== path[0] &&
                        !node.control.matches(':disabled')
                      )
                        return;
                    }
                  }
                  if (expanded && path[0] instanceof Element && opensPopup(path[0])) return;
                  toggleExpanded(p.id);
                }}
                onKeyDown={(e) => {
                  // A button in the card gets its own keys.
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleExpanded(p.id);
                  }
                }}
                className={clsx('cursor-pointer rounded-lg')}
              >
                {showSkeleton && (
                  <div
                    data-testid='dict-card-skeleton'
                    className='bg-base-200/50 h-12 animate-pulse rounded-sm'
                  />
                )}
                <div
                  ref={setContainerRef(p.id)}
                  onClick={handleContainerClick}
                  // `data-dict-content` + `--dict-font-scale` drive the
                  // popup font-size rules in globals.css (#4443): the
                  // light-DOM `font-size` cascade and the MDict shadow
                  // `::part(dict-content)` rule both read this scope.
                  data-dict-content=''
                  style={{ '--dict-font-scale': fontScale } as React.CSSProperties}
                  className={clsx(
                    'font-sans',
                    showSkeleton && 'hidden',
                    !isLoading &&
                      !expanded &&
                      'line-clamp-4 max-h-40 overflow-hidden [-webkit-box-orient:vertical] [display:-webkit-box]',
                  )}
                />
                {/* Stays while the next entry loads, for the arrow to keep the focus. */}
                {(!isLoading || (canGoBack && p.headwordsNear)) && (
                  <div
                    className={clsx(
                      'border-base-content/10 -me-4 mt-2 border-b pb-2',
                      p.headwordsNear && 'flex items-center',
                    )}
                  >
                    {p.id === BUILTIN_PROVIDER_IDS.context && aiServices.length > 1 ? (
                      <Select
                        ariaLabel={_('AI Service')}
                        value={getAIService('dictionary')?.id ?? ''}
                        onChange={(e) => setContextTranslator(e.target.value)}
                        options={aiServices.map((t) => ({ value: t.id, label: t.name }))}
                        className='not-eink:opacity-60 focus-visible:ring-base-content/15 -ms-3 h-6 min-h-6 text-xs focus-visible:ring-2'
                      />
                    ) : (
                      <span className='not-eink:opacity-60 text-xs'>{sourceLabel}</span>
                    )}
                    {p.headwordsNear && (
                      <div className='-my-1 ms-auto me-2 flex shrink-0 gap-3'>
                        {([-1, 1] as const).map((step) => (
                          <button
                            key={step}
                            type='button'
                            aria-label={step < 0 ? _('Previous') : _('Next')}
                            title={step < 0 ? _('Previous') : _('Next')}
                            onClick={() => void stepEntry(p, step)}
                            className='touch-target btn btn-ghost btn-square text-base-content/60 hover:text-base-content not-eink:hover:bg-base-200/60 h-8 min-h-8 w-8'
                          >
                            {step < 0 ? (
                              <MdChevronLeft size={20} className={clsx(mirror && '-scale-x-100')} />
                            ) : (
                              <MdChevronRight
                                size={20}
                                className={clsx(mirror && '-scale-x-100')}
                              />
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );

  const failedProviders = missedProviders.filter((p) => cards[p.id]?.state === 'error');
  const missedSection = missedProviders.length > 0 && (
    <section className={clsx(sectionClassName, 'text-sm')}>
      <h3 className='not-eink:opacity-60 mb-2 text-xs font-medium uppercase tracking-wide'>
        {_('Dictionaries')}
      </h3>
      {failedProviders.length < missedProviders.length && <p>{_('No results found')}</p>}
      {failedProviders.length > 0 && (
        <p>
          {_('Unable to search {{dictionaries}}', {
            dictionaries: failedProviders.map((p) => _(p.label)).join(', '),
          })}
        </p>
      )}
    </section>
  );

  const webSearchSection = webSearchProviders.length > 0 && (
    <section className={sectionClassName}>
      <h3 className='not-eink:opacity-60 mb-2 text-xs font-medium uppercase tracking-wide'>
        {_('Search the web')}
      </h3>
      <ul className='flex flex-col'>
        {webSearchProviders.map((p) => {
          const url = resolveWebSearchUrl(p.id);
          return (
            <li key={p.id}>
              <a
                href={url ?? '#'}
                target={isTauri ? undefined : '_blank'}
                rel='noopener noreferrer'
                onClick={(e) => onWebSearchClickTauri(e, p.id)}
                className='hover:bg-base-200/40 flex w-full items-center justify-between rounded-md px-2 py-3 text-start text-sm no-underline'
              >
                <span>{_(p.label)}</span>
                <MdChevronRight
                  className={clsx('not-eink:opacity-60', mirror && '-scale-x-100')}
                  size={18}
                />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );

  return (
    <div ref={bodyRef} className='relative flex h-full flex-col'>
      <div className='flex-1 overflow-y-auto'>
        {noProvidersAtAll ? (
          <div className='flex h-full flex-col items-center justify-center px-6 text-center'>
            <h1 className='text-base font-bold'>{_('No dictionaries enabled')}</h1>
            <p className='not-eink:opacity-70 mt-2 text-sm'>
              {_('Enable a dictionary in Settings → Language → Dictionaries.')}
            </p>
          </div>
        ) : xrayBookKey && !definitionsSection ? (
          <XRayStatus bookKey={xrayBookKey} word={currentWord} />
        ) : webSearchFirst ? (
          <>
            {webSearchSection}
            {definitionsSection || missedSection}
            {similarWordsSection}
          </>
        ) : (
          <>
            {definitionsSection || missedSection}
            {similarWordsSection}
            {webSearchSection}
          </>
        )}
      </div>
      {selected && startSearch && (
        <div
          className={clsx(
            'pointer-events-none absolute inset-x-0 flex justify-center',
            // Chrome on Android covers the end of the page with a search bar.
            !isTauri && getOSPlatform() === 'android' ? 'bottom-22' : 'bottom-3',
          )}
          style={{ paddingBottom: (safeAreaInsets?.bottom ?? 0) * 0.33 }}
        >
          <button
            type='button'
            onClick={() => {
              setSelected('');
              search(selectedWords(bodyRef.current) || selected);
            }}
            className='touch-target btn btn-contrast btn-sm pointer-events-auto rounded-full px-4'
          >
            {_('Look up')}
          </button>
        </div>
      )}
      {zoomedImageSrc && (
        <ModalPortal showOverlay={false}>
          <ImageViewer
            gridInsets={safeAreaInsets ?? ZERO_INSETS}
            src={zoomedImageSrc}
            onClose={closeZoomedImage}
          />
        </ModalPortal>
      )}
    </div>
  );
};
