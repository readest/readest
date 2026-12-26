import type { Transformer } from './types';

const HIDE = 'display:none!important';

// The rest of a tag after its name: a quoted value may hold a `>`.
const REST = `(?:[^>"']|"[^"]*"|'[^']*')*>`;
// An element with an id is kept, as a link can point at it.
const NO_ID = `(?!(?:[^>"']|"[^"]*"|'[^']*')*\\sid\\s*=)`;
const BR = `<br\\b${NO_ID}${REST}`;

// A <p> or <div> holding only whitespace (ideographic and no-break spaces
// included: `\s` matches both), <br>s and <span>s.
const BLANK_BLOCK =
  `<(p|div)\\b${NO_ID}${REST}` +
  `(?:\\s|&nbsp;|&#160;|&#xa0;|&#12288;|&#x3000;|${BR}|</?span\\b${NO_ID}${REST})*</\\1\\s*>`;

// A <br> right after another <br>, or right after a block boundary, only opens
// an empty line. Only ASCII whitespace may sit between: an ideographic space
// there is text, and hiding the <br> would push it onto the next line.
// A match starts at the tag before the run of <br>s, as Safari before 16.4
// can't parse a lookbehind.
const BLOCK = 'p|div|body|section|article|blockquote|h[1-6]|ul|ol|li|table|figure|hr';
const BREAK = `(?:<br\\b${REST}|</?(?:${BLOCK})\\b${REST})(?=[ \\t\\r\\n]*${BR})`;

// Text that only looks like markup is left alone: CDATA, and in a text/html
// section the text of a style or textarea. A script's text is code, and
// reaches the page when Allow JavaScript is on.
const RAW =
  '<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|' +
  ['script', 'style', 'textarea']
    .map((tag) => `<${tag}\\b(?:[^>"']|"[^"]*"|'[^']*')*?(?:/>|>[\\s\\S]*?</${tag}\\s*>)`)
    .join('|');

const BLANK_LINE = new RegExp(`${RAW}|(?:${BLANK_BLOCK}|${BREAK})(?:[ \\t\\r\\n]*${BR})*`, 'gi');
const RAW_START = /^<(?:!\[CDATA\[|script\b|style\b|textarea\b)/i;
const BLANK_BLOCK_START = new RegExp(`^${BLANK_BLOCK}`, 'i');
const TAG_START = new RegExp(`^<${REST}`);
const BR_TAG = new RegExp(BR, 'gi');
// The style attribute itself, reached by stepping over whole attributes, so a
// `style=` inside another value isn't taken for it.
const STYLE_ATTR =
  /^(<[^\s/>]+(?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*?\s+style\s*=\s*)(["'])([\s\S]*?)\2/i;

const hideTag = (tag: string) =>
  STYLE_ATTR.test(tag)
    ? tag.replace(STYLE_ATTR, (_, attr, quote, css) => `${attr}${quote}${css};${HIDE}${quote}`)
    : tag.replace(/\s*(\/?)>$/, ` style="${HIDE}"$1>`);

// Hides a blank block, but not a tag that only marks where the run starts, and
// every <br> after either.
const hideLines = (match: string) => {
  if (RAW_START.test(match)) return match;
  const block = BLANK_BLOCK_START.exec(match)?.[0];
  const head = block ?? TAG_START.exec(match)![0];
  const rest = match.slice(head.length).replace(BR_TAG, hideTag);
  return (block ? block.replace(TAG_START, hideTag) : head) + rest;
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
    return ctx.content.replace(BLANK_LINE, hideLines);
  },
};
