import type { Transformer } from './types';

const HIDE = 'display:none!important';

// A <p> or <div> holding only whitespace (ideographic and no-break spaces
// included: `\s` matches both), <br>s and <span>s. One with an id is kept, as a
// link can point at it.
const BLANK_BLOCK =
  '<(p|div)\\b(?![^>]*\\sid\\s*=)[^>]*>' +
  '(?:\\s|&nbsp;|&#160;|&#xa0;|&#12288;|&#x3000;|<br\\b[^>]*>|</?span\\b[^>]*>)*</\\1\\s*>';

// A <br> right after another <br>, or right after a block boundary, only opens
// an empty line. Only ASCII whitespace may sit between: an ideographic space
// there is text, and hiding the <br> would push it onto the next line.
const BLOCK = 'p|div|body|section|article|blockquote|h[1-6]|ul|ol|li|table|figure|hr';
const EXTRA_BR = `(?<=(?:<br\\b[^>]*>|</?(?:${BLOCK})\\b[^>]*>)[ \\t\\r\\n]*)<br\\b[^>]*>`;

const BLANK_LINE = new RegExp(`${BLANK_BLOCK}|${EXTRA_BR}`, 'gi');

const hideTag = (tag: string) => {
  const styled = tag.replace(
    /(\sstyle\s*=\s*)(["'])(.*?)\2/i,
    (_, attr, quote, css) => `${attr}${quote}${css};${HIDE}${quote}`,
  );
  return styled !== tag ? styled : tag.replace(/\s*(\/?)>$/, ` style="${HIDE}"$1>`);
};

/**
 * Hides the blank lines some books put between paragraphs: runs of <br>, and
 * paragraphs holding only spaces or a <br>. They are hidden rather than
 * removed, so every element and text node stays where CFIs (highlights,
 * bookmarks, the reading position) and KOReader's xpointers expect it.
 */
export const blankLinesTransformer: Transformer = {
  name: 'blankLines',

  transform: async (ctx) => {
    if (!ctx.viewSettings.removeBlankLines) return ctx.content;
    return ctx.content.replace(BLANK_LINE, (match) => match.replace(/^<[^>]*>/, hideTag));
  },
};
