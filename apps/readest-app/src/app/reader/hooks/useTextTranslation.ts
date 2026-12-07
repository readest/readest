import { useCallback, useEffect, useEffectEvent, useRef } from 'react';
import { FoliateView } from '@/types/view';
import { UseTranslatorOptions } from '@/services/translators';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useTranslator } from '@/hooks/useTranslator';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { walkTextNodes } from '@/utils/walk';
import { debounce } from '@/utils/debounce';
import { getLocale } from '@/utils/misc';
import { getDirFromLanguage } from '@/utils/rtl';
import { isValidLang } from '@/utils/lang';
import { getTranslators } from '@/services/translators';
import {
  extractSourcePayload,
  sanitizeTranslatedMarkup,
  splitMarkupIntoChunks,
} from '@/app/reader/utils/translationMarkup';
import { keepScrolledPosition } from '@/app/reader/utils/keepScrolledPosition';
import { resolveTargetLang, splitTextIntoChunks } from '@/services/translators/utils';

/**
 * Markup inflates the payload and the provider's length cap counts the tags,
 * while the chunker splits on sentence boundaries and would cut through a tag.
 * Rather than build markup-aware chunking, longer formatted paragraphs fall
 * back to the plain-text path (losing formatting, exactly as before).
 *
 * Set to the verified hard limit of the only provider that currently opts in:
 * Bing accepts exactly 1000 UTF-16 code units and answers `statusCode: 400` at
 * 1001. Anything lower needlessly gives up formatting on paragraphs that would
 * have fit.
 */
const MAX_MARKUP_PAYLOAD_CHARS = 1000;

/**
 * Builds the node appended to a source paragraph to carry its translation.
 *
 * A single <font> rather than nested wrappers: it keeps the CFI path into
 * translated text two levels shallower, and puts `display: block` on the
 * element itself instead of on a block nested inside an inline parent. <font>
 * specifically because book CSS never targets it (so the wrapper picks up no
 * styling from the book) and because it is on INLINE_FORMATTING_TAGS, so the
 * enclosing source div keeps its paragraph layout.
 *
 * `content` may be a plain string or a sanitized fragment carrying the source's
 * inline formatting — the markup inside is *meant* to inherit the book's rules
 * so the translation matches the original's styling.
 */
export const createTranslationTargetNode = ({
  translatedText,
  content,
  lang,
  targetBlockClassName,
  hidden,
  widthLineBreak,
}: {
  translatedText?: string;
  content?: DocumentFragment;
  lang: string;
  targetBlockClassName: string;
  hidden: boolean;
  widthLineBreak: boolean;
}) => {
  const wrapper = document.createElement('font');
  wrapper.className = `translation-target ${targetBlockClassName} ${hidden ? 'hidden' : ''}`.trim();
  wrapper.setAttribute('translation-element-mark', '1');
  wrapper.setAttribute('lang', lang);
  // Set the base direction from the target language so justified RTL text
  // (e.g. Arabic) aligns to the start (right) instead of inheriting the
  // source document's LTR direction.
  wrapper.setAttribute('dir', getDirFromLanguage(lang));
  if (widthLineBreak) {
    wrapper.appendChild(document.createElement('br'));
  }

  if (content) {
    wrapper.appendChild(content);
    // Unwrapped tags and joined chunks leave adjacent text nodes, which split
    // a word for selection and Word Lens.
    wrapper.normalize();
  } else {
    wrapper.appendChild(document.createTextNode(translatedText ?? ''));
  }
  return wrapper;
};

const SOURCE_HIDDEN_CLASS = 'translation-source-hidden';

export const groupTextNodesByDocument = (nodes: HTMLElement[]) => {
  const grouped = new Map<Document, HTMLElement[]>();
  nodes.forEach((node) => {
    const documentNodes = grouped.get(node.ownerDocument);
    if (documentNodes) {
      documentNodes.push(node);
    } else {
      grouped.set(node.ownerDocument, [node]);
    }
  });
  return grouped;
};

export const observeTextNodesByDocument = (
  nodes: HTMLElement[],
  createObserver: (document: Document) => IntersectionObserver,
) =>
  Array.from(groupTextNodesByDocument(nodes), ([document, documentNodes]) => {
    const observer = createObserver(document);
    documentNodes.forEach((node) => observer.observe(node));
    return observer;
  });

/**
 * Maps a fresh walk of the (possibly already translated) DOM back to one entry
 * per source paragraph.
 *
 * Two shapes have to be normalized. Generated `.translation-target` wrappers are
 * never source text, so they are dropped outright. A hidden original is *wrapped*
 * rather than erased, so `walkTextNodes` stops seeing direct text on the
 * paragraph, descends past it, and emits the `.translation-source-hidden` wrapper
 * instead — that one is folded back to the paragraph that owns it.
 *
 * Folding rather than dropping matters because `allTextNodes` is addressed by
 * index: `getTranslationContextNodes` slices a window around the visible nodes
 * and `findNodeIndicesInRange` maps the reading position to a slot. Dropping an
 * already translated paragraph shifts every index after it and leaves the
 * reading position unresolvable, which silently kills the read-ahead. Keeping
 * the paragraph is safe because `scheduleTranslation` and `translateElement`
 * both already bail when it holds a `.translation-target`.
 */
export const resolveTranslationSourceNodes = (nodes: HTMLElement[]) => {
  const sources: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  for (const node of nodes) {
    if (node.closest('.translation-target')) continue;
    const hider = node.closest<HTMLElement>(`.${SOURCE_HIDDEN_CLASS}`);
    const source = hider?.parentElement ?? node;
    if (seen.has(source)) continue;
    seen.add(source);
    sources.push(source);
  }
  return sources;
};

export const getTranslationContextNodes = (
  nodes: HTMLElement[],
  document: Document,
  visibleElements: Set<HTMLElement>,
) => {
  const documentNodes = nodes.filter((node) => node.ownerDocument === document);
  if (documentNodes.length === 0 || visibleElements.size === 0) return [];

  let firstIdx = documentNodes.length;
  let lastIdx = -1;
  for (const element of visibleElements) {
    const index = documentNodes.indexOf(element);
    if (index !== -1) {
      if (index < firstIdx) firstIdx = index;
      if (index > lastIdx) lastIdx = index;
    }
  }
  if (lastIdx === -1) return [];

  return documentNodes.slice(
    Math.max(0, firstIdx - 1),
    Math.min(documentNodes.length, lastIdx + 3),
  );
};

/**
 * Hides or restores a paragraph's original text.
 *
 * The original is wrapped in a `cfi-skip` element rather than having its text
 * erased. cfi-skip hoists the wrapper's children for indexing, so every source
 * text node keeps the exact index and offset it had unwrapped — a highlight on
 * the original still resolves whether or not the original is on screen. Erasing
 * the text (the previous approach) destroyed that anchor.
 */
export const setSourceVisibility = (el: HTMLElement, visible: boolean) => {
  const existing = el.querySelector(`:scope > .${SOURCE_HIDDEN_CLASS}`);
  if (visible) {
    if (existing) existing.replaceWith(...Array.from(existing.childNodes));
    return;
  }
  if (existing) return;

  const sourceNodes = Array.from(el.childNodes).filter(
    (node) =>
      !(node.nodeType === Node.ELEMENT_NODE && (node as Element).closest('.translation-target')),
  );
  if (!sourceNodes.length) return;

  const hider = document.createElement('font');
  hider.className = SOURCE_HIDDEN_CLASS;
  hider.setAttribute('cfi-skip', '');
  el.insertBefore(hider, sourceNodes[0]!);
  sourceNodes.forEach((node) => hider.appendChild(node));
};

export function useTextTranslation(
  bookKey: string,
  view: FoliateView | HTMLElement | null,
  widthLineBreak = false,
  targetBlockClassName = 'translation-target-block',
) {
  const _ = useTranslation();
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setIsLoading = useReaderStore((s) => s.setIsLoading);
  const viewSettings = getViewSettings(bookKey);
  // Reactive: triggers translate-in-range on every page turn so the
  // visible viewport's translations refresh. Reads from
  // readerProgressStore only.
  const progress = useBookProgress(bookKey);

  const enabled = useRef(viewSettings?.translationEnabled);
  const provider = viewSettings?.translationProvider;
  const book = useBookDataStore((s) => s.getBookData(bookKey)?.book);
  const targetLang = resolveTargetLang(viewSettings?.translateTargetLang, book);
  const promptId = viewSettings?.translationPromptId;
  const showTranslateSourceRef = useRef(viewSettings?.showTranslateSource);

  // The book's own language beats provider auto-detection, which can misfire on
  // short or mixed fragments. Pass it only when the book declares a valid tag:
  // getPrimaryLanguage falls back to 'en' for missing/mul/zxx/unknown values, and
  // treating that fallback as a declared source would disable auto-detection.
  // Undefined falls back to the translator's AUTO.
  const declaredLang = Array.isArray(book?.metadata?.language)
    ? book.metadata.language[0]
    : book?.metadata?.language;
  const sourceLang = isValidLang(declaredLang) ? book?.primaryLanguage : undefined;

  const { translate, translator } = useTranslator({
    provider,
    sourceLang,
    targetLang: targetLang || getLocale(),
    promptId,
    bookTitle: book?.title,
    bookAuthor: book?.author,
  } as UseTranslatorOptions);

  // `translationProvider` is a loose string in settings, so match by name
  // rather than narrowing to TranslatorName.
  const translatorPreservesMarkup = !!getTranslators().find(
    (translator) => translator.name === provider,
  )?.preservesMarkup;
  const translationRef = useRef({
    translate,
    provider,
    targetLang,
    promptId,
    translatorPreservesMarkup,
    sourceLang,
  });
  const observerRefs = useRef<IntersectionObserver[]>([]);
  const translatedElements = useRef<HTMLElement[]>([]);
  const allTextNodes = useRef<HTMLElement[]>([]);
  const translationQueue = useRef<HTMLElement[]>([]);
  const scheduledTranslations = useRef(new Set<HTMLElement>());
  const retriedElements = useRef(new WeakSet<HTMLElement>());
  const activeTranslations = useRef(0);
  // A reset starts a fresh queue while its previous requests can still resolve.
  const translationGeneration = useRef(0);
  // Read through a ref: the queue drains from observer callbacks created on
  // earlier renders. Batching providers ask for more in-flight paragraphs.
  const maxConcurrentRef = useRef(5);
  maxConcurrentRef.current = translator?.concurrency ?? 5;
  const pendingDOMUpdates = useRef<Array<[Document, () => void]>>([]);
  const batchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A translation can resolve after the hook is gone. Scheduling its DOM work
  // then would start a fresh 50 ms timer that runs against a torn-down
  // environment (and, in tests, after the document is gone: `Node is not
  // defined`), so both the resolve path and the batcher check this first.
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      translationGeneration.current++;
      // The `[view]` cleanup misses these when translation was off at mount.
      if (batchTimerRef.current) {
        clearTimeout(batchTimerRef.current);
        batchTimerRef.current = null;
      }
      observerRefs.current.forEach((observer) => observer.disconnect());
      observerRefs.current = [];
      translationQueue.current = [];
      scheduledTranslations.current = new Set();
      pendingDOMUpdates.current = [];
    };
  }, []);

  // A translation drawn, hidden or removed moves the text after it: run each
  // section's changes keeping the text in view in place.
  const changeInPlace = (changes: Array<[Document, () => void]>) => {
    for (const doc of new Set(changes.map(([doc]) => doc))) {
      const change = () => changes.forEach(([d, fn]) => d === doc && fn());
      if (view && 'renderer' in view) keepScrolledPosition(view.renderer, doc, change);
      else change();
    }
  };

  const toggleTranslationVisibility = (visible: boolean) => {
    changeInPlace(
      translatedElements.current.map((element) => [
        element.ownerDocument,
        () => {
          const translationTargets = element.querySelectorAll('.translation-target');
          translationTargets.forEach((target) => {
            if (visible) {
              target.classList.remove('hidden');
            } else {
              target.classList.add('hidden');
            }
          });
          setSourceVisibility(element, visible ? !!showTranslateSourceRef.current : true);
        },
      ]),
    );
  };

  const hintInitialTranslating = () => {
    setIsLoading(bookKey, true);
    eventDispatcher.dispatch('hint', {
      bookKey,
      message: _('Translating...'),
    });
    hintTimerRef.current = setTimeout(() => {
      hintTimerRef.current = null;
      setIsLoading(bookKey, false);
    }, 2000);
  };

  const observeTextNodes = () => {
    if (!view || !enabled.current) return;

    const nodes = resolveTranslationSourceNodes(
      walkTextNodes(view, ['pre', 'code', 'math', 'rt', 'rp']),
    );
    console.log(
      'Observing text nodes for translation:',
      nodes.length,
      // nodes.map((n) => n.textContent),
    );
    allTextNodes.current = nodes;
    observerRefs.current.forEach((observer) => observer.disconnect());
    observerRefs.current = observeTextNodesByDocument(nodes, createTranslationObserver);
  };

  const updateTranslation = () => {
    translationGeneration.current++;
    translationQueue.current = [];
    scheduledTranslations.current = new Set();
    // A new generation gets a fresh retry budget; the generation guards keep old
    // completions from touching it.
    retriedElements.current = new WeakSet();
    activeTranslations.current = 0;
    if (batchTimerRef.current) {
      clearTimeout(batchTimerRef.current);
      batchTimerRef.current = null;
    }
    pendingDOMUpdates.current = [];
    changeInPlace(
      translatedElements.current.map((element) => [
        element.ownerDocument,
        () => {
          const translationTargets = element.querySelectorAll('.translation-target');
          translationTargets.forEach((target) => target.remove());
          // The hidden source wrapper is `display: none`, so a paragraph left with
          // neither a target nor a visible original renders blank for as long as the
          // re-translation is in flight, and stays blank if that translation fails.
          setSourceVisibility(element, true);
        },
      ]),
    );

    translatedElements.current = [];
  };

  const createTranslationObserver = (document: Document) => {
    const visibleElements = new Set<HTMLElement>();
    const Observer = document.defaultView?.IntersectionObserver ?? IntersectionObserver;
    return new Observer(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            visibleElements.add(entry.target as HTMLElement);
          } else {
            visibleElements.delete(entry.target as HTMLElement);
          }
        }

        const nodes = getTranslationContextNodes(allTextNodes.current, document, visibleElements);
        nodes.forEach((node) => scheduleTranslation(node));
      },
      { threshold: 0 },
    );
  };

  const scheduleTranslation = (el: HTMLElement) => {
    if (!enabled.current) return;
    if (el.classList.contains('translation-target')) return;
    if (el.querySelector('.translation-target')) return;
    if (scheduledTranslations.current.has(el)) return;
    scheduledTranslations.current.add(el);
    translationQueue.current.push(el);
    drainTranslationQueue();
  };

  const drainTranslationQueue = () => {
    const generation = translationGeneration.current;
    while (
      activeTranslations.current < maxConcurrentRef.current &&
      translationQueue.current.length > 0
    ) {
      const el = translationQueue.current.shift()!;
      if (el.querySelector('.translation-target') || !enabled.current) {
        scheduledTranslations.current.delete(el);
        // A discarded retry never ran: release its reservation so a later
        // failure (e.g. after re-enabling) can still retry.
        retriedElements.current.delete(el);
        continue;
      }
      activeTranslations.current++;
      translateElement(el, generation).finally(() => {
        if (generation !== translationGeneration.current) return;
        activeTranslations.current--;
        drainTranslationQueue();
      });
    }
    if (translationQueue.current.length === 0 && activeTranslations.current === 0) {
      setTimeout(() => {
        setIsLoading(bookKey, false);
      }, 500);
    }
  };

  const batchDOMUpdate = (doc: Document, update: () => void) => {
    if (!mountedRef.current) return;
    pendingDOMUpdates.current.push([doc, update]);
    if (!batchTimerRef.current) {
      batchTimerRef.current = setTimeout(() => {
        batchTimerRef.current = null;
        changeInPlace(pendingDOMUpdates.current.splice(0));
      }, 50);
    }
  };

  const recreateTranslationObserver = () => {
    observerRefs.current.forEach((observer) => observer.disconnect());
    observerRefs.current = observeTextNodesByDocument(
      allTextNodes.current,
      createTranslationObserver,
    );
  };

  const translateElement = async (el: HTMLElement, generation: number) => {
    const scheduled = scheduledTranslations.current;
    let pendingDOMUpdate = false;
    try {
      if (!enabled.current) return;
      const { translate, targetLang, translatorPreservesMarkup } = translationRef.current;
      const payload = extractSourcePayload(el);
      const text = payload.text.replaceAll('\n', '').trim();
      if (!text || el.classList.contains('translation-target')) return;
      // Round-trip the paragraph's inline markup when the provider repositions
      // tags for us; otherwise send bare text. Markup is split at run
      // boundaries so a long formatted paragraph still keeps its formatting
      // instead of falling back — each chunk is well-formed on its own.
      const markupChunks =
        translatorPreservesMarkup && payload.hasMarkup
          ? splitMarkupIntoChunks(payload.html, MAX_MARKUP_PAYLOAD_CHARS, splitTextIntoChunks)
          : [];
      const useMarkup = markupChunks.length > 0;

      const translated = await translate(useMarkup ? markupChunks : [text]);
      if (!mountedRef.current || generation !== translationGeneration.current) return;
      const translatedText = translated.join('');
      if (!translatedText || text === translatedText) return;
      retriedElements.current.delete(el);

      let content: DocumentFragment | undefined;
      if (useMarkup) {
        // Sanitize per chunk: each was translated independently, and a chunk
        // that loses everything must not discard its siblings.
        const combined = el.ownerDocument.createDocumentFragment();
        for (const chunk of translated) {
          const part = sanitizeTranslatedMarkup(chunk, payload.allowedAttrs, el.ownerDocument);
          if (part) combined.appendChild(part);
        }
        content = combined.childNodes.length ? combined : undefined;
      }

      const wrapper = createTranslationTargetNode({
        // Falls back to the raw string when markup was not used or did not
        // survive sanitizing, which is exactly the previous behaviour.
        translatedText,
        content,
        lang: targetLang || getLocale(),
        targetBlockClassName,
        hidden: !enabled.current,
        widthLineBreak,
      });

      if (el.querySelector('.translation-target')) {
        return;
      }
      pendingDOMUpdate = true;
      batchDOMUpdate(el.ownerDocument, () => {
        scheduled.delete(el);
        if (!enabled.current || el.querySelector('.translation-target')) return;
        el.classList.add('translation-source');
        setSourceVisibility(el, !!showTranslateSourceRef.current);
        el.appendChild(wrapper);
        translatedElements.current.push(el);
        // Translations land long after the section's annotations were drawn, so
        // any highlight anchored inside this paragraph has to be re-attached.
        eventDispatcher.dispatch('translation-inserted', { bookKey, element: el });
      });
    } catch (err) {
      console.warn('Translation failed:', err);
      // One retry for a transient failure; a paragraph that fails twice is left
      // untranslated rather than retried forever. Check enabled before spending
      // the budget: scheduleTranslation drops the retry when translation is off,
      // and a dropped retry must not count against the paragraph.
      if (
        mountedRef.current &&
        enabled.current &&
        generation === translationGeneration.current &&
        !retriedElements.current.has(el)
      ) {
        retriedElements.current.add(el);
        // Keep el marked scheduled so the finally below does not undo the
        // re-schedule that follows.
        pendingDOMUpdate = true;
        scheduled.delete(el);
        scheduleTranslation(el);
      }
    } finally {
      if (!pendingDOMUpdate) scheduled.delete(el);
    }
  };

  const findNodeIndicesInRange = (range: Range, nodes: HTMLElement[]) => {
    const startContainer = range.startContainer;
    const endContainer = range.endContainer;

    let startIndex = -1;
    let endIndex = -1;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      if (node === startContainer || node.contains(startContainer)) {
        if (startIndex === -1) startIndex = i;
      }
      if (node === endContainer || node.contains(endContainer)) {
        endIndex = i;
      }
    }
    if (startIndex !== -1 && endIndex === -1) {
      endIndex = startIndex;
    }

    return { startIndex, endIndex };
  };

  const scheduleTranslationInRange = (range: Range) => {
    // Indexed across every loaded section, so near a section's end the window
    // reaches the start of the next one before it is read or shown.
    const nodes = allTextNodes.current;
    const { startIndex, endIndex } = findNodeIndicesInRange(range, nodes);
    if (startIndex === -1) return;
    const beforeContext = 2;
    const afterContext = 5;
    nodes
      .slice(Math.max(0, startIndex - beforeContext), endIndex + afterContext + 1)
      .forEach(scheduleTranslation);
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const translateInRange = useCallback(debounce(scheduleTranslationInRange, 500), [
    scheduleTranslationInRange,
  ]);

  const handlePlaybackPosition = useEffectEvent((event: CustomEvent) => {
    const detail = event.detail as { bookKey: string; playbackRange?: Range };
    if (
      detail.bookKey === bookKey &&
      enabled.current &&
      getViewSettings(bookKey)?.ttsReadAloudText !== 'source' &&
      detail.playbackRange
    ) {
      // Audio can run ahead of layout when page following is unavailable.
      scheduleTranslationInRange(detail.playbackRange);
    }
  });

  useEffect(() => {
    if (!view || !('renderer' in view)) return;
    const onPosition = (event: CustomEvent) => handlePlaybackPosition(event);
    eventDispatcher.on('tts-position', onPosition);
    return () => eventDispatcher.off('tts-position', onPosition);
  }, [view]);

  useEffect(() => {
    if (enabled.current && progress) {
      const { range } = progress;
      translateInRange(range);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress]);

  useEffect(() => {
    const previous = translationRef.current;
    translationRef.current = {
      translate,
      provider,
      targetLang,
      promptId,
      translatorPreservesMarkup,
      sourceLang,
    };
    if (!viewSettings) return;

    const enabledChanged = enabled.current !== viewSettings.translationEnabled;
    const providerChanged = previous.provider !== provider;
    const targetLangChanged = previous.targetLang !== targetLang;
    const promptChanged = previous.promptId !== promptId;
    const sourceLangChanged = previous.sourceLang !== sourceLang;
    const showTranslateSourceChanged =
      showTranslateSourceRef.current !== viewSettings.showTranslateSource;

    if (enabledChanged) {
      enabled.current = viewSettings.translationEnabled;
    }

    if (showTranslateSourceChanged) {
      showTranslateSourceRef.current = viewSettings.showTranslateSource;
    }

    const translationChanged =
      providerChanged ||
      targetLangChanged ||
      promptChanged ||
      sourceLangChanged ||
      showTranslateSourceChanged;
    if (translationChanged) updateTranslation();

    if (enabledChanged) {
      toggleTranslationVisibility(viewSettings.translationEnabled);
      if (enabled.current) observeTextNodes();
    } else if (translationChanged && enabled.current && view) {
      recreateTranslationObserver();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, viewSettings, provider, targetLang, promptId, translate, translatorPreservesMarkup]);

  const onSectionLoad = useEffectEvent(() => {
    if (!enabled.current) return;
    observeTextNodes();
    hintInitialTranslating();
  });

  useEffect(() => {
    if (!view) return;

    const handleLoad = () => onSectionLoad();
    if ('renderer' in view) {
      view.addEventListener('load', handleLoad);
    } else {
      observeTextNodes();
    }
    return () => {
      if ('renderer' in view) {
        view.removeEventListener('load', handleLoad);
      }
      observerRefs.current.forEach((observer) => observer.disconnect());
      observerRefs.current = [];
      translatedElements.current = [];
      translationGeneration.current++;
      translationQueue.current = [];
      scheduledTranslations.current = new Set();
      activeTranslations.current = 0;
      if (batchTimerRef.current) {
        clearTimeout(batchTimerRef.current);
        batchTimerRef.current = null;
      }
      if (hintTimerRef.current) {
        clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
      pendingDOMUpdates.current = [];
      setIsLoading(bookKey, false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
}
