import type { TransformContext, Transformer } from './types';

// Only curly quotes need a vertical form. Corner quotes already take their
// vertical shape in vertical text, and replacing them too would lose which
// quote the book had when a selection is turned back (#8873).
const verticalQuotationsMapHans: Record<string, string> = {
  '“': '﹃',
  '”': '﹄',
  '‘': '﹁',
  '’': '﹂',
};

const verticalQuotationsMapHant: Record<string, string> = {
  '“': '﹁',
  '”': '﹂',
  '‘': '﹃',
  '’': '﹄',
};

const getVerticalQuotationsMap = (
  ctx: Pick<TransformContext, 'primaryLanguage' | 'userLocale'>,
) => {
  const traditionalChineseLocales = ['zh-Hant', 'zh-TW', 'zh_TW'];
  return traditionalChineseLocales.includes(ctx.primaryLanguage || '') ||
    traditionalChineseLocales.includes(ctx.userLocale)
    ? verticalQuotationsMapHant
    : verticalQuotationsMapHans;
};

const quotationsMapHans2Hant = {
  '“': '「',
  '”': '」',
  '‘': '『',
  '’': '』',
  '﹃': '﹁',
  '﹄': '﹂',
  '﹁': '﹃',
  '﹂': '﹄',
};

export const punctuationTransformer: Transformer = {
  name: 'punctuation',

  transform: async (ctx) => {
    if (!ctx.viewSettings.replaceQuotationMarks) return ctx.content;

    let result = ctx.content;

    const convertChineseVariant = ctx.viewSettings.convertChineseVariant;
    const reversePunctuationTransform = ctx.reversePunctuationTransform || false;
    const shouldConvertChineseVariants = convertChineseVariant && convertChineseVariant !== 'none';
    if (shouldConvertChineseVariants) {
      for (const [s, t] of Object.entries(quotationsMapHans2Hant)) {
        const shouldReverse = reversePunctuationTransform !== convertChineseVariant.includes('2s');
        const [from, to] = shouldReverse ? [t, s] : [s, t];
        result = result.replace(new RegExp(from, 'g'), to);
      }
    }

    const shouldTransformVertical = ctx.viewSettings.vertical;
    if (shouldTransformVertical) {
      for (const [original, vertical] of Object.entries(getVerticalQuotationsMap(ctx))) {
        if (ctx.reversePunctuationTransform) {
          result = result.replace(new RegExp(vertical, 'g'), original);
        } else {
          result = result.replace(new RegExp(original, 'g'), vertical);
        }
      }
    }

    return result;
  },
};

/**
 * The vertical step of the transform above, on a loaded section. A section is
 * transformed before its styles say how it is set, so one that turns the book
 * vertical (the first open, a chapter after a horizontal cover) still has its
 * curly quotes. One character for one, so positions in the text hold.
 */
export const applyVerticalQuotationMarks = (
  doc: Document,
  ctx: Pick<TransformContext, 'primaryLanguage' | 'userLocale'>,
) => {
  const punctuationMap = getVerticalQuotationsMap(ctx);
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    const replaced = text.data.replace(/[“”‘’]/g, (quote) => punctuationMap[quote]!);
    if (replaced !== text.data) text.data = replaced;
  }
};
