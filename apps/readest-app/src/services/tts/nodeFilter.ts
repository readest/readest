import { createRejectFilter } from '@/utils/node';
import { isMutedRubyNode } from '@/utils/ruby';

// Mirrors foliate's `blockTags` in tts.js (not exported): the elements that
// start a block of speech.
export const BLOCK_TAGS = new Set([
  'article',
  'aside',
  'audio',
  'blockquote',
  'caption',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'dd',
  'figure',
  'footer',
  'form',
  'figcaption',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'math',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'tr',
]);

// Node filter shared by the live TTS instance and the timeline enumeration —
// the two MUST segment identically or timeline sentences drift from marks.
export const createTTSNodeFilter = ({ skipEmbeddedTranslation = false } = {}) => {
  const reject = createRejectFilter({
    tags: ['canvas', 'br'],
    // Footnotes/endnotes are hidden in the rendered page (see the
    // `.epubtype-footnote`/`aside[epub|type]` rules in getPageLayoutStyles);
    // skip them in TTS too, including for background sections whose
    // documents are loaded without those styles.
    classes: [
      'annotationLayer',
      'epubtype-footnote',
      'duokan-footnote-content',
      'duokan-footnote-item',
      // A bilingual book's translations while Hide Embedded Translation hides
      // them (getTranslationStyles).
      ...(skipEmbeddedTranslation ? ['immersive-translate-target-wrapper'] : []),
    ],
    attributeTokens: [
      {
        tag: 'aside',
        attribute: 'epub:type',
        tokens: ['footnote', 'endnote', 'note', 'rearnote'],
      },
    ],
    // Note markers: a linked one, or a bare superscript such as <sup>17</sup>
    // (#6790). A superscript with letters (1<sup>st</sup>) is still read.
    contents: [
      { tag: 'a', content: /^[\[\(]?[\*\d]+[\)\]]?$/ },
      { tag: 'sup', content: /^\s*[\[\(]?[\*\d†‡§]+[\)\]]?\s*$/ },
    ],
  });
  // Ruby is decided per base-run/reading pair rather than by tag name: a kana
  // <rt> is spoken in place of the kanji it annotates, anything else keeps the
  // pre-#5539 behaviour of speaking the base and dropping the annotation.
  return (node: Node): number => {
    // A chunk can start with thousands of empty paragraphs from earlier chunks.
    // Skip a placeholder before another block. Keep the last one before inline
    // text: its range is where that text is read from.
    if (
      node.nodeType === Node.ELEMENT_NODE &&
      BLOCK_TAGS.has((node.nextSibling as Element | null)?.localName ?? '') &&
      !node.hasChildNodes() &&
      (node as Element).hasAttribute('data-foliate-chunk')
    )
      return NodeFilter.FILTER_REJECT;
    return isMutedRubyNode(node) ? NodeFilter.FILTER_REJECT : reject(node);
  };
};
