import {
  MONOSPACE_FONTS,
  SANS_SERIF_FONTS,
  SERIF_FONTS,
  FALLBACK_FONTS,
  CJK_SANS_SERIF_FONTS,
  CJK_SERIF_FONTS,
} from '@/services/constants';
import { BookFormat, FIXED_LAYOUT_FORMATS, ViewSettings } from '@/types/book';
import {
  themes,
  getDefaultThemeColor,
  Palette,
  CustomTheme,
  generateLightPalette,
  generateDarkPalette,
} from '@/styles/themes';
import { createFontCSS, CustomFont } from '@/styles/fonts';
import { isDialogueHighlightActive } from './dialogueHighlight';
import { readStoredAmbientIsDarkMode } from './ambientLight';
import { INLINE_FORMATTING_SELECTOR } from './inlineTags';
import { getOSPlatform } from './misc';
import { isWebKitEngine } from './ua';
import {
  getDarkMonochromeFilter,
  INVERTED_TEXT_LIFT_FILTER,
  mountInvertedTextLiftFilter,
  WHITE_TRANSPARENCY_FILTER,
} from './imageBackground';
import { classifyAndTagStandaloneDiagrams } from './imageClassifier';
import {
  LINK_HIT_AREA_CLASS,
  LINK_HIT_AREA_PX,
  SCROLL_WRAPPER_CLASS,
  SCROLL_WRAPPER_FIT_CLASS,
} from './scrollable';

/**
 * Build the resolved CSS font-family lists (serif / sans-serif / monospace)
 * from the user's font settings. Each value is a ready-to-use `font-family`
 * string ending in the matching generic family. Shared by getFontStyles (which
 * exposes them as CSS variables inside the reader iframe) and getBaseFontFamily
 * (which applies the body font directly to top-level UI such as the RSVP overlay).
 */
const buildFontFamilyLists = (
  serif: string,
  sansSerif: string,
  monospace: string,
  defaultCJKFont: string,
  fallbackFonts: string[] = [],
) => {
  const lastSerifFonts = ['Georgia', 'Times New Roman'];
  const serifFonts = [
    serif,
    ...(defaultCJKFont !== serif ? [defaultCJKFont] : []),
    ...fallbackFonts,
    ...SERIF_FONTS.filter(
      (font) => font !== serif && font !== defaultCJKFont && !lastSerifFonts.includes(font),
    ),
    ...CJK_SERIF_FONTS.filter((font) => font !== serif && font !== defaultCJKFont),
    ...lastSerifFonts.filter(
      (font) => SERIF_FONTS.includes(font) && !lastSerifFonts.includes(defaultCJKFont),
    ),
    ...FALLBACK_FONTS,
  ];
  const sansSerifFonts = [
    sansSerif,
    ...(defaultCJKFont !== sansSerif ? [defaultCJKFont] : []),
    ...fallbackFonts,
    ...SANS_SERIF_FONTS.filter((font) => font !== sansSerif && font !== defaultCJKFont),
    ...CJK_SANS_SERIF_FONTS.filter((font) => font !== sansSerif && font !== defaultCJKFont),
    ...FALLBACK_FONTS,
  ];
  const monospaceFonts = [monospace, ...MONOSPACE_FONTS.filter((font) => font !== monospace)];
  const quote = (fonts: string[]) => fonts.map((font) => `"${font}"`).join(', ');
  // For the end of a list, after its generic.
  const fallback = fallbackFonts.length ? `, ${quote(fallbackFonts)}` : '';
  return {
    serif: `${quote(serifFonts)}, serif`,
    sansSerif: `${quote(sansSerifFonts)}, sans-serif`,
    monospace: `${quote(monospaceFonts)}, monospace${fallback}`,
    fallback,
  };
};

/**
 * Resolve the body font-family string (serif or sans-serif chain, per the
 * user's "Default Font" setting) for use outside the reader iframe — e.g. the
 * RSVP overlay, which renders in the top document and can't read the iframe's
 * --serif/--sans-serif CSS variables. Custom fonts are already mounted in the
 * top document, so the returned chain resolves them by family name.
 */
export const getBaseFontFamily = (viewSettings: ViewSettings): string => {
  const families = buildFontFamilyLists(
    viewSettings.serifFont!,
    viewSettings.sansSerifFont!,
    viewSettings.monospaceFont!,
    viewSettings.defaultCJKFont!,
    viewSettings.fallbackFonts,
  );
  return viewSettings.defaultFont!.toLowerCase() === 'serif' ? families.serif : families.sansSerif;
};

/**
 * Both body font chains from the user's font settings, for top-level UI that
 * offers a serif / sans-serif choice (the quote card).
 */
export const getFontFamilies = (viewSettings: ViewSettings) => {
  const families = buildFontFamilyLists(
    viewSettings.serifFont!,
    viewSettings.sansSerifFont!,
    viewSettings.monospaceFont!,
    viewSettings.defaultCJKFont!,
    viewSettings.fallbackFonts,
  );
  return { serif: families.serif, sans: families.sansSerif };
};

/**
 * The body font size, in CSS px, that the reader applies to the book, for
 * top-level UI that shows book text outside the iframe.
 */
export const getBaseFontSize = (viewSettings: ViewSettings): number => {
  // scale the font size on-the-fly so that we can sync the same font size on different devices
  const isMobile = ['ios', 'android'].includes(getOSPlatform());
  const fontScale = isMobile ? 1.25 : 1;
  // Only for backward compatibility, new viewSettings.zoomLevel will always be 100 for EPUBs
  const zoomScale = (viewSettings.zoomLevel || 100) / 100.0;
  return viewSettings.defaultFontSize! * fontScale * zoomScale;
};

const getFontStyles = (
  serif: string,
  sansSerif: string,
  monospace: string,
  defaultFont: string,
  defaultCJKFont: string,
  fontSize: number,
  minFontSize: number,
  fontWeight: number,
  overrideFont: boolean,
  ignorePublisherFonts: string[],
  fallbackFonts?: string[],
) => {
  const families = buildFontFamilyLists(serif, sansSerif, monospace, defaultCJKFont, fallbackFonts);
  const defaultFontFamily = defaultFont.toLowerCase() === 'serif' ? '--serif' : '--sans-serif';
  // Linux fonts such as DejaVu Sans carry black-and-white glyphs for emoji like
  // 😭, and Chromium draws them in place of the color emoji font when the font
  // stack reaches them first (#8690). `unicode` makes it skip fonts without
  // color glyphs for characters that default to emoji presentation. Other
  // platforms don't get it: it also draws a few text-default emoji (✌ ☝ ✍) as
  // text, which Chromium draws in color otherwise. Providers sets it on the UI.
  // It goes on every element with !important because a book's font or
  // font-variant shorthand resets it (InDesign writes font-variant: normal into
  // every paragraph style). The layer makes it win over the book's own
  // !important shorthands too, whatever their specificity.
  const emojiPresentation =
    getOSPlatform() === 'linux'
      ? '@layer emoji-presentation { * { font-variant-emoji: unicode !important; } }'
      : '';
  // Normalize publisher body-copy sizes (the Readium CSS element set) so the
  // configured font size applies even when the book sets explicit sizes on its
  // paragraphs (#5420). Opt-in via "Override Book Font" since it also flattens
  // intentional sizing on these elements. Fixed layouts are unaffected: their
  // renderer has no setStyles, so this is only injected into reflowable docs.
  const bodyFontSizeOverride = `
    p, li, div, pre, dd {
      font-size: max(1rem, var(--min-font-size, 8px)) !important;
    }
  `;
  const fontStyles = `
    html {
      --serif: ${families.serif};
      --sans-serif: ${families.sansSerif};
      --monospace: ${families.monospace};
      ${families.fallback && `--fallback-fonts: ${families.fallback};`}
      ${overrideFont ? '' : ignorePublisherFonts.map((f) => `--book-${f}: var(--${f});`).join(' ')}
      --font-size: ${fontSize}px;
      --min-font-size: ${minFontSize}px;
      --font-weight: ${fontWeight};
    }
    html, body {
      font-size: ${fontSize}px !important;
      font-weight: ${fontWeight};
      -webkit-text-size-adjust: none;
      text-size-adjust: none;
    }
    /* Zero specificity (:where) so ANY ebook font-family declaration — even
       one on the html element itself, at equal (0,0,1) specificity — wins the
       cascade regardless of injection order. Books like Pandoc-generated
       EPUBs declare their font on the html element; a plain html rule here
       ties on specificity and wins only by being appended later, silently
       overriding the book's embedded font with the app's default font
       (mobile especially, whose default font is sans-serif). */
    :where(html) {
      font-family: var(${defaultFontFamily}) ${overrideFont ? '!important' : ''};
    }
    ${emojiPresentation}
    /* higher specificity than ebook built-in font styles */
    html body {
      ${overrideFont ? `font-family: var(${defaultFontFamily}) !important;` : ''}
    }
    font[size="1"] {
      font-size: ${minFontSize}px;
    }
    font[size="2"] {
      font-size: ${minFontSize * 1.5}px;
    }
    font[size="3"] {
      font-size: ${fontSize}px;
    }
    font[size="4"] {
      font-size: ${fontSize * 1.2}px;
    }
    font[size="5"] {
      font-size: ${fontSize * 1.5}px;
    }
    font[size="6"] {
      font-size: ${fontSize * 2}px;
    }
    font[size="7"] {
      font-size: ${fontSize * 3}px;
    }
    /* hardcoded inline font size */
    [style*="font-size: 16px"], [style*="font-size:16px"] {
      font-size: 1rem !important;
    }
    /* The revert pass below deliberately excludes pre/code/kbd, so this is the
       only rule that applies the app's code font and it has to swap sides with
       the toggle. Off: zero specificity, so a book's own code font wins. On:
       above the book, and !important is not enough on its own because
       specificity still breaks ties between important author declarations. */
    ${overrideFont ? 'html body :is(pre, code, kbd)' : ':where(pre, code, kbd)'} {
      font-family: var(--monospace) ${overrideFont ? '!important' : ''};
      font-variant-ligatures: none;
    }
    body *:not(pre, code, kbd, .code):not(pre *, code *, kbd *, .code *) {
      ${overrideFont ? 'font-family: revert !important;' : ''}
    }
    ${overrideFont ? bodyFontSizeOverride : ''}
  `;
  return fontStyles;
};

/** The stroke that Extra Thickness draws around text; 10 is about as heavy as bold. */
export const getTextStrokeWidth = (textThickness: number) => `${textThickness / 200}em`;

// A book's drawings and outlined text, where text inherits a stroke under its glyphs.
const defaultPaintOrder = `:where(svg:not([paint-order]), [style*='text-stroke']:not([style*='paint-order'])) {
    paint-order: normal;
  }`;

/**
 * Extra Thickness (#9014): a stroke in the text's own color, so a font with one
 * weight gets thicker too, and without moving a line. It is inherited, which
 * leaves text the book outlines itself alone. Furigana would inherit the width
 * meant for the text under it, and gets one for its own size.
 *
 * The stroke goes under the glyphs. Over them, WebKit draws both without the
 * font smoothing of macOS, and the first steps came out thinner than none. A
 * book's drawings and outlined text would lose half their outline that way, and
 * keep their own order: here, and in transformStylesheet for its style sheets.
 */
export const getTextThicknessStyles = (root: string, textThickness?: number) =>
  textThickness
    ? `
    ${root}, ${root} rt {
      -webkit-text-stroke-width: ${getTextStrokeWidth(textThickness)};
      paint-order: stroke;
    }
    :where(${root}) ${defaultPaintOrder}
  `
    : '';

/** True for #fff, #f5f5f5, rgb(255,…), etc. Used when rewriting EPUB CSS in dark mode. */
const isLightCssColor = (value: string): boolean => {
  const v = value.trim().toLowerCase();
  if (v === 'white') return true;
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1]!;
    const expand =
      h.length === 3
        ? h
            .split('')
            .map((c) => c + c)
            .join('')
        : h;
    const r = parseInt(expand.slice(0, 2), 16);
    const g = parseInt(expand.slice(2, 4), 16);
    const b = parseInt(expand.slice(4, 6), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.85;
  }
  const rgb = v.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  if (rgb?.[1] != null && rgb[2] != null && rgb[3] != null) {
    const r = parseInt(rgb[1], 10);
    const g = parseInt(rgb[2], 10);
    const b = parseInt(rgb[3], 10);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.85;
  }
  return false;
};

const getDarkModeLightBackgroundOverrides = (bg: string) => `
    /* Callout boxes often use inline white/light backgrounds while html/body set dark fg. */
    *[style*="background-color: #fff"], *[style*="background-color:#fff"],
    *[style*="background-color: #ffffff"], *[style*="background-color:#ffffff"],
    *[style*="background-color: white"], *[style*="background-color:white"],
    *[style*="background: #fff"], *[style*="background:#fff"],
    *[style*="background: #ffffff"], *[style*="background:#ffffff"],
    *[style*="background: white"], *[style*="background:white"],
    *[style*="background-color: rgb(255"], *[style*="background-color:rgb(255"],
    *[style*="background: rgb(255"], *[style*="background:rgb(255"] {
      background-color: ${bg} !important;
    }
    /* Force transparent, not the theme bg: the dark page fill already comes from
       the paginator container / reader grid cell, while an opaque body paints over
       the host background texture (#4446) — and foliate captures docBackground once
       per section load, so the body must stay transparent regardless of texture
       state. Book-forced light page backgrounds still get neutralized (#4392) since
       the theme-dark fill shows through. */
    body.theme-dark {
      background-color: transparent !important;
    }
`;

const getEinkSelectionStyles = () => {
  return `
    ::selection {
      color: var(--theme-bg-color);
      background: var(--theme-fg-color);
    }
    ::-moz-selection {
      color: var(--theme-bg-color);
      background: var(--theme-fg-color);
    }
  `;
};

// Chromium's default selection colors force near-black text (on blue when
// focused, on grey when not), unreadable on a dark page — most visibly on the
// selection a lookup popup holds while it has focus (#6503). Setting only the
// background keeps each element's own text color, and pdf.js's transparent
// text layer stays transparent.
const getDarkSelectionStyles = (primary: string) => `
    ::selection {
      background: color-mix(in srgb, ${primary} 40%, transparent);
    }
  `;

const getDialogueHighlightStyles = (viewSettings: ViewSettings, themeCode: ThemeCode) => {
  // Background and text are independent switches; off means the default
  // (theme primary tint for the background, inherited text). An empty stored
  // value (e.g. carried over from older configs) also falls back to default.
  const bgBase = viewSettings.dialogueHighlight
    ? viewSettings.dialogueHighlightCustomColor && viewSettings.dialogueHighlightColor
      ? viewSettings.dialogueHighlightColor
      : themeCode.primary
    : null;
  const bgDecl = (percent: number) =>
    bgBase
      ? `\n    background-color: color-mix(in srgb, ${bgBase} ${percent}%, transparent) !important;`
      : '';
  const text =
    viewSettings.dialogueHighlightCustomTextColor && viewSettings.dialogueHighlightTextColor
      ? `\n    color: ${viewSettings.dialogueHighlightTextColor} !important;`
      : '';
  // A thin outline works even when the font has only regular/bold faces. It goes
  // under the glyphs: over them, WebKit on a Mac draws the text lighter.
  const stroke = viewSettings.textThickness
    ? `calc(${getTextStrokeWidth(viewSettings.textThickness)} + 0.2px)`
    : '0.2px';
  const weight =
    viewSettings.dialogueHighlightWeight === 'slightly-heavier'
      ? `\n    -webkit-text-stroke: ${stroke} currentColor !important;\n    paint-order: stroke !important;`
      : viewSettings.dialogueHighlightWeight === 'bold'
        ? '\n    font-weight: bold !important;'
        : '';
  // Without a background the clone repeats nothing, and iOS 16's WebKit
  // stops wrapping a line that holds a cloned inline (#7765).
  const clone = bgBase
    ? '\n    box-decoration-break: clone;\n    -webkit-box-decoration-break: clone;'
    : '';
  return `
  /* Dialogue lines tinted with the custom color or, by default, the theme's
     primary color. !important so the tint survives "Override Book Color",
     which repaints spans/paragraphs with the theme background at the same
     importance level but lower specificity. */
  .readest-dialogue {${bgDecl(22)}${text}${weight}
    border-radius: 0.2em;${clone}
  }
  .readest-dialogue-block {${bgDecl(12)}${text}${weight}
    border-radius: 0.3em;
  }${
    viewSettings.dialogueHighlightItalic
      ? `
  /* Italic runs marked like quoted dialogue; nested marks drop their own
     tint so overlapping translucent backgrounds don't stack. */
  :is(i, em) {${bgDecl(22)}${text}${weight}
    border-radius: 0.2em;${clone}
  }
  :is(i, em) :is(i, em, .readest-dialogue), .readest-dialogue :is(i, em) {
    background-color: transparent !important;
  }`
      : ''
  }${
    viewSettings.dialogueHighlightWeight === 'bold'
      ? `
  .readest-dialogue-block *, .readest-dialogue *${viewSettings.dialogueHighlightItalic ? ', :is(i, em) *' : ''} {
    font-weight: bold !important;
  }`
      : viewSettings.dialogueHighlightWeight === 'slightly-heavier'
        ? `
  :where(.readest-dialogue-block, .readest-dialogue${viewSettings.dialogueHighlightItalic ? ', i, em' : ''}) ${defaultPaintOrder}`
        : ''
  }
`;
};

const getColorStyles = (
  overrideColor: boolean,
  invertImgColorInDark: boolean,
  themeCode: ThemeCode,
  backgroundTextureId: string,
  isEink: boolean,
  isFootnote: boolean,
  transparentImageBackground: boolean,
) => {
  const { bg, fg, primary, isDarkMode } = themeCode;
  const hasBackgroundTexture = !!backgroundTextureId && backgroundTextureId !== 'none';
  const texturedFootnote = isFootnote && hasBackgroundTexture;
  // Over a background texture, Override Book Color still forces the text
  // colors but fills backgrounds with transparent so the texture shows (#6712).
  const overrideBg = hasBackgroundTexture ? 'transparent' : bg;
  // A book's own `color: … !important` on a more specific selector beats the
  // override's element rules below, so a title kept its dim publisher color on
  // a dark page (#8697). transformStylesheet routes those colors through
  // --override-text-color, set only here.
  const overrideBookTextColor = overrideColor && isDarkMode;
  // Tables keep the darker tint they get in dark mode (see `blockquote, table *`).
  const tableBg =
    hasBackgroundTexture || !isDarkMode ? overrideBg : `color-mix(in srgb, ${bg} 80%, #000)`;
  // Gaiji, inline glyphs and monochrome diagrams are drawn as ink in the text
  // color on a clear ground (#7981), blended normally: screen would lighten the
  // ink over the page color Override Book Color paints behind them. Invert
  // Image In Dark Mode inverts them like every other image instead.
  const darkInk = isDarkMode && !invertImgColorInDark;
  // Books are designed for a light page, so their hardcoded black only takes the
  // theme color where it would be unreadable, or where the reader asked for it.
  const replaceBlackText = isDarkMode || overrideColor;
  const colorStyles = `
    html {
      --bg-texture-id: ${backgroundTextureId};
      --theme-bg-color: ${bg};
      --theme-fg-color: ${fg};${replaceBlackText ? `\n      --black-text-color: ${fg};` : ''}
      --theme-primary-color: ${primary};
      --override-color: ${overrideColor};${overrideBookTextColor ? `\n      --override-text-color: ${fg};` : ''}
      color-scheme: ${isDarkMode ? 'dark' : 'light'};
    }
    ${texturedFootnote && !overrideColor ? 'html' : 'html, body'} {
      color: ${fg};
    }
    ${isEink ? getEinkSelectionStyles() : isDarkMode ? getDarkSelectionStyles(primary) : ''}
    html[has-background], body[has-background] {
      --background-set: var(--theme-bg-color);
    }
    html {
      background-color: var(--theme-bg-color, transparent);
      background: var(--background-set, none);
    }
    body {
      ${isEink && !texturedFootnote ? `background-color: ${bg} !important;` : ''}
      ${texturedFootnote && overrideColor ? 'background-color: transparent !important;' : ''}
    }
    section, aside, blockquote, article, nav, header, footer, main, figure,
    div, p, font, h1, h2, h3, h4, h5, h6, li, span {
      ${overrideColor ? `background-color: ${overrideBg} !important;` : ''}
      ${overrideColor ? `color: ${fg} !important;` : ''}
      ${overrideColor ? `border-color: ${fg} !important;` : ''}
    }
    pre, span { /* inline code blocks */
      ${overrideColor ? `background-color: ${overrideBg} !important;` : ''}
    }${
      overrideColor && !hasBackgroundTexture
        ? `
    /* A span's background is painted after the text of the line above, so at a
       line height below the font's height it covers that line's descenders
       (#8716). A span whose parent the rules above already fill needs none. */
    :is(section, aside, blockquote, article, nav, header, footer, main, figure,
    div, p, font, h1, h2, h3, h4, h5, h6, li, span, pre) > span {
      background-color: transparent !important;
    }`
        : ''
    }${
      overrideColor
        ? `
    /* A book's own cell, row and column colors and background images give
       way too (#7415). Whatever sits inside a cell is transparent, so it shows
       the cell's color (or the texture) instead of a second shade behind the
       text, and inherits its text color (the theme color from the cell, the
       link color inside a link), so white text set for a dark cell stays
       readable. The cell rule ties on specificity with p, span and pre above,
       so it must come after them. */
    table, colgroup, col, thead, tbody, tfoot, tr, th, td, caption {
      background-color: ${tableBg} !important;
      background-image: none !important;
      color: ${fg} !important;
      border-color: ${fg} !important;
    }
    :is(th, td, caption) * {
      background-color: transparent !important;
      color: inherit !important;
    }`
        : ''
    }
    a:any-link {
      ${overrideColor ? `color: ${primary} !important;${overrideBookTextColor ? ` --override-text-color: ${primary};` : ''}` : isDarkMode ? `color: ${primary};` : ''}
    }${
      overrideColor
        ? `
    /* the text color above must not reach a link's own text, such as a
       footnote marker wrapped in a span (#7573) */
    a:any-link :is(section, aside, blockquote, article, nav, header, footer, main, figure,
    div, p, font, h1, h2, h3, h4, h5, h6, li, span) {
      color: inherit !important;
    }`
        : ''
    }
    /* left off hovered links, so a book's own a:hover style applies (#6859) */
    a:any-link:where(:not(:hover)) {
      text-decoration: ${isEink ? 'underline' : 'none'};
    }
    body.pbg {
      ${isDarkMode && !texturedFootnote ? `background-color: ${bg} !important;` : ''}
    }
    /* Light mode only: multiply with a dark page background erases the image
       (#5250, #9520). */
    img {
      ${transparentImageBackground ? `filter: ${WHITE_TRANSPARENCY_FILTER}${isDarkMode && invertImgColorInDark ? ' invert(100%)' : ''};` : isDarkMode && invertImgColorInDark ? 'filter: invert(100%);' : ''}
      ${!transparentImageBackground && overrideColor && !isDarkMode ? 'mix-blend-mode: multiply;' : ''}
    }
    ${
      transparentImageBackground
        ? `svg image { filter: ${WHITE_TRANSPARENCY_FILTER}${isDarkMode && invertImgColorInDark ? ' invert(100%)' : ''}; }
    img, svg image { mix-blend-mode: normal !important; background-color: transparent !important; }`
        : ''
    }
    svg, img {
      ${overrideColor ? `background-color: transparent !important;` : ''};
    }
    /* horizontal rule #1649 */
    *:has(> hr.background-img):not(body) {
      background-color: ${bg};
    }
    hr.background-img {
      mix-blend-mode: multiply;
    }
    p[width][height] > img:only-child {
      ${isDarkMode && overrideColor ? '' : 'mix-blend-mode: multiply;'}
    }
    /* inline images and gaiji */
    *:has(> img.has-text-siblings):not(body) {
      ${overrideColor ? `background-color: ${overrideBg};` : ''}
    }
    *:has(> img[class*="gaiji"]):not(body) {
      ${overrideColor ? `background-color: ${overrideBg};` : ''}
    }
    p img.has-text-siblings,
    span img.has-text-siblings,
    sup img.has-text-siblings,
    img.has-text-siblings,
    img[class*="gaiji"] {
      ${darkInk ? `filter: ${getDarkMonochromeFilter(fg)};` : ''}
      mix-blend-mode: ${darkInk ? 'normal' : isDarkMode ? 'screen' : 'multiply'};
    }
    ${
      isDarkMode
        ? `*:has(> img.monochrome-diagram):not(body) {
      ${overrideColor ? `background-color: ${overrideBg};` : ''}
    }
    img.monochrome-diagram {
      ${darkInk ? `filter: ${getDarkMonochromeFilter(fg)};` : ''}
      mix-blend-mode: ${darkInk ? 'normal' : 'screen'};
    }
    p[width][height] > img.monochrome-diagram:only-child {
      mix-blend-mode: ${darkInk ? 'normal' : 'screen'};
    }`
        : ''
    }
    table:has(> colgroup) {
      table-layout: fixed;
    }
    /* break-word, never anywhere: overflow-wrap:anywhere (and its legacy alias
       word-break:break-word) count mid-word break opportunities in min-content
       sizing, which drops every cell's minimum to a single character. Auto table
       layout then hands the whole width to the widest column and shreds a short
       label column into a stack of letters (#5681). break-word leaves intrinsic
       sizes alone and still breaks a long token that overflows its cell; a table
       too wide for its column scrolls in its wrapper instead (#4029, #4391). */
    td, th {
      overflow-wrap: break-word;
    }
    /* code */
    body.theme-dark code {
      ${isDarkMode ? `color: ${fg}cc;` : ''}
      ${isDarkMode ? `background: color-mix(in srgb, ${bg} 90%, #000);` : ''}
      ${isDarkMode ? `background-color: color-mix(in srgb, ${bg} 90%, #000);` : ''}
    }
    blockquote {
      ${isDarkMode ? `background: color-mix(in srgb, ${bg} 80%, #000);` : ''}
    }
    /* Only tint table descendants when the user has opted into color override.
       By default, leave them transparent so a plain table (and the invisible
       spacer cells some books use for vertical layout) keeps the page
       background instead of a different shade. Illegible light/zebra table
       backgrounds are handled separately by the dark-mode light-background
       rewriters (getDarkModeLightBackgroundOverrides / transformStylesheet).
       See #4419 (and #2377, which this gate originally fixed). */
    blockquote, table * {
      ${isDarkMode && overrideColor ? `background: color-mix(in srgb, ${bg} 80%, #000);` : ''}
      ${isDarkMode && overrideColor ? `background-color: color-mix(in srgb, ${bg} 80%, #000);` : ''}
    }
    ${
      replaceBlackText
        ? `/* override inline hardcoded text color, and any color that starts like
       black: it is unreadable on a dark page too */
    font[color="#000000"], font[color="#000"], font[color="black"],
    font[color="rgb(0,0,0)"], font[color="rgb(0, 0, 0)"],
    *[style*="color: rgb(0,0,0)"], *[style*="color: rgb(0, 0, 0)"], *[style*="color: black"],
    *[style*="color:rgb(0,0,0)"], *[style*="color:rgb(0, 0, 0)"], *[style*="color:black"],
    *[style*="color: #000"], *[style*="color:#000"] {
      color: ${fg} !important;
    }`
        : ''
    }
    ${isDarkMode && !overrideColor ? getDarkModeLightBackgroundOverrides(bg) : ''}
    /* for the Gutenberg eBooks */
    #pg-header * {
      color: inherit !important;
    }
    .x-ebookmaker, .x-ebookmaker-cover, .x-ebookmaker-coverpage {
      background-color: unset !important;
    }
    /* for the Feedbooks eBooks */
    .chapterHeader, .chapterHeader * {
      border-color: unset;
      background-color: ${bg} !important;
    }
    .calibre {
      color: unset;
      background-color: unset;
    }
  `;
  return colorStyles;
};

export const LINK_TOUCH_HOLD_CLASS = 'link-touch-hold';
export const TEXT_SELECTED_CLASS = 'text-selected';
export { LINK_HIT_AREA_CLASS };
export const MAX_ENLARGED_LINKS = 1000;

const getPageLayoutStyles = (
  marginTop: number,
  marginRight: number,
  marginBottom: number,
  marginLeft: number,
  zoomLevel: number,
  writingMode: string,
  vertical: boolean,
  useBookLayout: boolean,
) => {
  // Under Use Book Layout, a standalone image takes the size the book's CSS
  // gives it (#7417). Glyph images keep the reset. applyImageStyle adds
  // `alone-on-line` after it has read the image with the reset in effect.
  const imgReset = useBookLayout
    ? 'img:not(:where(.alone-on-line:not(.has-text-siblings, [class*="gaiji"])))'
    : 'img';
  return `
  html {
    /* The paginator forces this on the root in paginated mode only; scrolled
       mode needs it too or a long URL runs past the viewport (#7154).
       break-word, not anywhere: see the td, th rule (#5681). */
    overflow-wrap: break-word !important;
    --margin-top: ${marginTop}px;
    --margin-right: ${marginRight}px;
    --margin-bottom: ${marginBottom}px;
    --margin-left: ${marginLeft}px;
  }
  html, body {
    ${writingMode === 'auto' ? '' : `writing-mode: ${writingMode} !important;`}
    max-height: unset;
    -webkit-touch-callout: none;
    -webkit-user-select: text;
  }
  /* EBPAJ matter pages (title, credits, notices) put a vertical full-height box
     in a horizontal root. Orthogonal to the root, its 100% is the whole
     viewport, so end-aligned credits fall past the bottom margin (#7372).
     Size it to the paginator's content box, which is right in any writing mode. */
  body.paginated-mode > .main.vrtl.height-100per {
    height: calc(var(--available-height) * 1px) !important;
  }
  /* EBPAJ cover pages put a single img.fit inside body.p-cover > .main > p
     with no block-axis centering, so a width-constrained cover on a portrait
     screen sticks to the top edge (and under the notch when the header is off).
     No :only-child on the img: the next-section skip link (a11y.ts) is
     appended inside that <p>. */
  body.paginated-mode:is(.p-cover, [epub|type~="cover"]) > .main:has(> p:only-child > img.fit) {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: calc(var(--available-height) * 1px);
  }
  body.paginated-mode:is(.p-cover, [epub|type~="cover"]) > .main:has(> p:only-child > img.fit) > p {
    margin-block: 0 !important;
  }
  body {
    overflow: unset;
    zoom: ${zoomLevel};
    padding: unset;
    margin: unset;
  }
  /* -webkit-touch-callout on html/body does not reach descendant images in
     Android WebView, and the native image callout collides with the reader's
     touch handlers and can freeze the app */
  img {
    -webkit-touch-callout: none;
    -webkit-user-drag: none;
  }
  /* Chromium snaps a long press onto any link in reach of the finger, and a
     link long press starts no selection (#6242); set while a touch is held */
  html.${LINK_TOUCH_HOLD_CLASS} a[href] {
    pointer-events: none !important;
  }
  /* Linked images must still receive Android's long-press contextmenu. */
  html.${LINK_TOUCH_HOLD_CLASS} a[href] img:not([zy-enlarge-src="none"]),
  html.${LINK_TOUCH_HOLD_CLASS} a[href] svg:not([zy-enlarge-src="none"]) image {
    pointer-events: auto !important;
  }
  svg:where(:not([width])), ${imgReset}:where(:not([width])) {
    width: auto;
  }
  svg:where(:not([height])), ${imgReset}:where(:not([height])) {
    height: auto;
  }
  figure > div:has(img) {
    height: auto !important;
  }
  /* enlarge the clickable area of links, in documents opted in by applyLinkHitArea */
  html.${LINK_HIT_AREA_CLASS} a {
    position: relative !important;
  }
  html.${LINK_HIT_AREA_CLASS} a::before {
    content: '';
    position: absolute;
    inset: -${LINK_HIT_AREA_PX}px;
  }
  /* the enlarged area swallows the text around a link, so a selection dragged
     next to a footnote marker snaps away (#6566); set while text is selected */
  html.${TEXT_SELECTED_CLASS} a::before {
    pointer-events: none;
  }

  .${SCROLL_WRAPPER_CLASS} {
    display: block;
    overflow: auto;
    max-width: 100%;
    touch-action: pan-x pan-y;
    scrollbar-width: thin;
    -webkit-overflow-scrolling: touch;
  }
  .${SCROLL_WRAPPER_FIT_CLASS} {
    overflow: visible;
  }
  .${SCROLL_WRAPPER_CLASS} > table {
    display: table !important;
    max-width: 100%;
  }
  /* A scroll container is monolithic in CSS fragmentation, so a scrolling
     wrapper can't break across columns: taller than the page, it overflows the
     column and every row past the first page is clipped and unreachable
     (#6129). Clamp the wrapper — not the table, whose max-height Chromium and
     WebKit treat as a minimum — to one page so it scrolls vertically in place.
     A fit wrapper is overflow:visible and its rows paginate normally. */
  body.paginated-mode .${SCROLL_WRAPPER_CLASS}:not(.${SCROLL_WRAPPER_FIT_CLASS}) {
    max-height: calc(var(--available-height) * 1px);
  }
  pre, code {
    white-space: pre-wrap !important;
    scrollbar-width: none;
  }
  math {
    overflow: auto;
    scrollbar-width: none;
    max-height: calc(var(--available-height) * 1px);
  }
  table, math {
    max-width: calc(var(--available-width) * 1px);
  }

  .epubtype-footnote,
  aside[epub|type~="endnote"],
  aside[epub|type~="footnote"],
  aside[epub|type~="note"],
  aside[epub|type~="rearnote"] {
    display: none;
  }

  /* Now begins really dirty hacks to fix some badly designed epubs */
  .duokan-footnote-content,
  .duokan-footnote-item {
    display: none;
  }

  .duokan-image-gallery-cell {
    height: calc(var(--available-height) * 1px);
  }

  .duokan-image-gallery-cell img {
    height: 90%;
  }

  div:has(> img, > svg) {
    max-width: 100% !important;
  }

  body.paginated-mode td:has(img), body.paginated-mode td :has(img) {
    max-height: calc(var(--available-height) * 0.8 * 1px);
  }

  body.paginated-mode img {
    max-width: 100%;
    max-height: calc(var(--available-height) * 1px);
    object-fit: contain;
  }

  body.paginated-mode svg {
    max-width: 100%;
    max-height: calc(var(--available-height) * 1px);
  }

  /* A section holding only an image (a cover, a plate) has it sized to the
     page. A top margin above it makes its line taller than the page, and the
     rest goes onto the next page: WebKit cuts the image there, Chromium moves
     it whole and leaves a blank page (#6676). */
  body.paginated-mode :has(.lone-image) {
    margin-block-start: 0 !important;
  }
  /* WebKit never moves anything taller than a page: it cuts it where it falls.
     An image sized to the page sits on the baseline with the line's descent
     under it, so its line is a few px taller than the page and the image is
     cut across two pages. Chromium moves it whole. Aligning an image alone on
     its line to the top drops the descent, so its line fits; an image that
     shares its line with text keeps the book's alignment.
     A block that ends exactly on a page boundary also carries the margin after
     it onto the next page, where Chromium drops it, so a second page-tall image
     went a page further and left a blank page. Ending the line 1px early lets
     WebKit drop that margin; :where() lets a book's own margin win.
     -webkit-line-box-contain is supported only by WebKit (#6676). */
  @supports (-webkit-line-box-contain: replaced) {
    body.paginated-mode img.alone-on-line:not(.has-text-siblings),
    body.paginated-mode .lone-image {
      vertical-align: top;
    }
    :where(body.paginated-mode img.alone-on-line:not(.has-text-siblings)) {
      margin-block-end: -1px;
    }
  }

  body.scroll-mode img {
    max-width: 100%;
    object-fit: contain;
  }

  figure.code {
    overflow: unset !important;
  }

  /* some epubs set insane inline-block for p */
  p {
    display: block;
  }

  /* inline images without dimension */
  .ie6 img {
    width: unset;
    height: unset;
  }
  sup img {
    height: 1em;
  }
  img.has-text-siblings {
    ${vertical ? 'width: 1em;' : 'height: 1em;'}
  }
  img[class*="gaiji"] {
    ${vertical ? 'width: 1em;' : 'height: 1em;'}
  }
  /* Baseline is only Readest's default: applyImageStyle adds this class when the
     book leaves vertical-align at its initial value, so an author-set value
     (e.g. a CJK glyph-substitution image nudged with vertical-align: -0.15em)
     keeps winning. See #4866. */
  img.has-text-siblings-baseline {
    vertical-align: baseline;
  }
  /* Only an image beside bare text right in a div is made a block (#2189).
     Text in a sibling element, like the count beside a footer icon, keeps the
     image on its line. */
  :is(div) > img.beside-bare-text[style*="object-fit"] {
    display: block;
    height: auto;
    vertical-align: unset;
  }
  .duokan-footnote img:not([class]) {
    width: 0.8em;
    height: 0.8em;
  }
  div:has(img.singlepage) {
    position: relative;
    width: auto;
    height: auto;
  }
  /* some mobi */
  p[width][height] > img:only-child { 
    width: unset !important;
    height: unset !important;
  }

  /* page break */
  body.paginated-mode div[style*="page-break-after: always"],
  body.paginated-mode div[style*="page-break-after:always"],
  body.paginated-mode p[style*="page-break-after: always"],
  body.paginated-mode p[style*="page-break-after:always"] {
    margin-bottom: calc(var(--available-height) * 1px);
  }

  .br {
    display: flow-root;
  }

  .h5_mainbody {
    overflow: unset !important;
  }
`;
};

// Paragraph-scoped CSS controlled by the Paragraph section of the Layout
// panel. Gated by BookStyle.useBookLayout: when true, this chunk is skipped
// and the book's own paragraph formatting takes over.
const CJK_LANGS = ['zh', 'ja', 'ko'];
const CJK_LANG_SELECTOR = CJK_LANGS.map((lang) => `:lang(${lang})`).join(', ');
// What a text line in a vertical book holds besides INLINE_FORMATTING_TAGS,
// which is also the translation sanitizer's allowlist and can't grow for this.
// :where() keeps the image classes from raising a selector's specificity.
const VERTICAL_LINE_SELECTOR = `${INLINE_FORMATTING_SELECTOR}, code, s, ruby, rb, rt, rtc, rp, br, :where(img[class*="gaiji"], img.has-text-siblings)`;
const getParagraphLayoutStyles = (
  overrideLayout: boolean,
  paragraphMargin: number,
  lineSpacing: number,
  wordSpacing: number,
  letterSpacing: number,
  textIndent: number,
  justify: boolean,
  hyphenate: boolean,
  vertical: boolean,
  writingMode: string,
) => {
  // A book set in vertical text positions its lines with first-line indents,
  // top and bottom margins and left (top) alignment, and wraps scenes in divs:
  // Override Book Layout treats those as it does when off (#9387). In a book
  // the reader turned vertical they were written for horizontal lines, so they
  // are still overridden there.
  const verticalBook = overrideLayout && vertical && writingMode === 'auto';
  const overrideLine = overrideLayout && !verticalBook ? '!important' : '';
  const inlineSelector = verticalBook ? VERTICAL_LINE_SELECTOR : INLINE_FORMATTING_SELECTOR;
  return `
  html {
    --default-text-align: ${justify ? 'justify' : 'start'};
    hanging-punctuation: allow-end last;
    orphans: 2;
    widows: 2;
  }
  html, body {
    text-align: var(--default-text-align);
  }
  /* Authored text-wrap: pretty (e.g. Standard Ebooks' core.css) makes engines
     that justify with it (Safari 26+, recent Chromium) overshoot inter-word
     gaps and blocks the Word Spacing setting (#5582). Only the style longhand
     is reset so an authored nowrap mode survives, and only on justified text
     containers so balanced headings keep their rag. */
  ${justify ? 'html, body, p, li, blockquote, dd { text-wrap-style: auto !important; }' : ''}
  [align="left"] { text-align: left; }
  [align="right"] { text-align: right; }
  [align="center"] { text-align: center; }
  [align="justify"] { text-align: justify; }
  /* Some badly designed EPUBs put their line-height on body; drop it so the
     Line Spacing setting below, not an inherited value, spaces the text. It
     lives in this chunk so Use Book Layout lets the book's body value
     inherit (#6088). */
  body {
    line-height: unset;
  }
  :is(hgroup, header) p {
      text-align: unset;
      hyphens: unset;
  }
  /* The div clause treats a div as paragraph-like only when every descendant is
     inline formatting (INLINE_FORMATTING_TAGS). Anything injected into a book
     paragraph at runtime — the translation target, its preserved markup, the
     a11y skip link — must use a tag from that list, or the enclosing div drops
     this whole rule and reverts to the book's default line spacing, indent and
     hyphenation. */
  p, blockquote, dd, div:not(:has(*:not(${inlineSelector}))) {
    line-height: ${lineSpacing} ${overrideLayout ? '!important' : ''};
    word-spacing: ${wordSpacing}px ${overrideLayout ? '!important' : ''};
    letter-spacing: ${letterSpacing}px ${overrideLayout ? '!important' : ''};
    text-indent: ${textIndent}em ${overrideLine};
    -webkit-hyphens: ${hyphenate ? 'auto' : 'manual'} ${overrideLayout ? '!important' : ''};
    hyphens: ${hyphenate ? 'auto' : 'manual'} ${overrideLayout ? '!important' : ''};
    -webkit-hyphenate-limit-before: 3;
    -webkit-hyphenate-limit-after: 2;
    -webkit-hyphenate-limit-lines: 2;
    hanging-punctuation: allow-end last;
    widows: 2;
  }
  /* A book's li { margin: 0 2em } narrows the text again at every list level.
     Override Book Layout drops the end side only: with ul { padding: 0 } the
     start side is what keeps an outside marker on the page. */
  li {
    line-height: ${lineSpacing} ${overrideLayout ? '!important' : ''};
    -webkit-hyphens: ${hyphenate ? 'auto' : 'manual'} ${overrideLayout ? '!important' : ''};
    hyphens: ${hyphenate ? 'auto' : 'manual'} ${overrideLayout ? '!important' : ''};
    ${overrideLayout ? 'margin-inline-end: unset !important;' : ''}
  }
  /* Shrinks the browser's 40px list padding, and never grows it at large font
     sizes. The layer loses to every unlayered book rule, a reset like
     * { padding: 0 } included, and still beats the browser's. */
  ${overrideLayout ? '@layer list-indent { ul, ol { padding-inline-start: min(1.5em, 40px); } }' : ''}
  p.aligned-center, blockquote.aligned-center,
  dd.aligned-center, div.aligned-center {
    text-align: center ${overrideLayout ? '!important' : ''};
  }
  p.aligned-left, blockquote.aligned-left,
  dd.aligned-left, div.aligned-left {
    ${justify && overrideLine ? 'text-align: justify !important;' : ''}
  }
  p.aligned-right, blockquote.aligned-right,
  dd.aligned-right, div.aligned-right {
    text-align: right ${overrideLayout ? '!important' : ''};
  }
  p.aligned-justify, blockquote.aligned-justify,
  dd.aligned-justify, div.aligned-justify {
    ${!justify && overrideLayout ? 'text-align: initial !important;' : ''};
  }
  /* An image that starts a paragraph must not take the indent: sized to the
     column, it would overhang by the indent and paint a strip on the next page
     (#6198). applyImageStyle marks such paragraphs; selectors can't see text,
     so :only-child also matched a footnote icon inside text. */
  p.leading-image {
    text-indent: initial !important;
  }
  blockquote[align="center"], div[align="center"],
  p[align="center"], dd[align="center"],
  p.aligned-center, blockquote.aligned-center,
  dd.aligned-center, div.aligned-center,
  li p, ol p, ul p, td p {
    text-indent: initial !important;
  }
  /* Some converted books use an inline-only <blockquote> for every paragraph
     (#6656); under override it is spaced like a <p>, while a quote wrapping
     block content keeps its indent. */
  p${overrideLayout ? `, blockquote:not(:has(*:not(${inlineSelector})))` : ''} {
    ${vertical ? `margin-left: ${paragraphMargin}em ${overrideLayout ? '!important' : ''};` : ''}
    ${vertical ? `margin-right: ${paragraphMargin}em ${overrideLayout ? '!important' : ''};` : ''}
    ${vertical ? `margin-top: unset ${overrideLine};` : ''}
    ${vertical ? `margin-bottom: unset ${overrideLine};` : ''}
    ${!vertical ? `margin-top: ${paragraphMargin}em ${overrideLayout ? '!important' : ''};` : ''}
    ${!vertical ? `margin-bottom: ${paragraphMargin}em ${overrideLayout ? '!important' : ''};` : ''}
    ${!vertical ? `margin-left: unset ${overrideLayout ? '!important' : ''};` : ''}
    ${!vertical ? `margin-right: unset ${overrideLayout ? '!important' : ''};` : ''}
  }
  ${!vertical && overrideLayout ? 'blockquote.main-text { margin-inline: 0 !important; }' : ''}
  div${verticalBook ? `:where(:not(:has(*:not(${inlineSelector}))))` : ''} {
    ${vertical && overrideLayout ? `margin-left: ${paragraphMargin}em !important;` : ''}
    ${vertical && overrideLayout ? `margin-right: ${paragraphMargin}em !important;` : ''}
    ${!vertical && overrideLayout ? `margin-top: ${paragraphMargin}em !important;` : ''}
    ${!vertical && overrideLayout ? `margin-bottom: ${paragraphMargin}em !important;` : ''}
  }
  p > font:only-child { 
    display: flow-root; 
  }

  ${CJK_LANG_SELECTOR} {
    widows: 1;
    orphans: 1;
  }

  /* workaround for some badly designed epubs */
  div.left *, p.left * { text-align: left; }
  div.right *, p.right * { text-align: right; }
  div.center *, p.center * { text-align: center; }
  div.justify *, p.justify * { text-align: justify; }

  img.pi {
    ${vertical ? 'transform: rotate(90deg);' : ''}
    ${vertical ? 'transform-origin: center;' : ''}
    ${vertical ? 'height: 2em;' : ''}
    ${vertical ? `width: ${lineSpacing}em;` : ''}
    ${vertical ? `vertical-align: unset;` : ''}
  }

  .nonindent, .noindent {
    text-indent: unset !important;
  }
`;
};

// Zero-specificity fallback for the paragraph chunk's CJK widow/orphan lift
// above. Use Book Layout skips that chunk wholesale, taking the lift with it,
// so a CJK book wearing the placeholder `en` its conversion tool stamped
// (#6672) falls back to the UA default of 2 and the page-bottom gap the lift
// closes comes back. It is scoped to the section root on purpose: a direct
// declaration beats an inherited value at any specificity, so an element-wide
// fallback would stomp widows/orphans the book declares on html or body and
// expects its paragraphs to inherit. From the root the 1s flow to every
// paragraph the book says nothing about, while a declaration at any ancestor
// — or on the paragraph itself — still wins.
const getCJKLineFlowStyles = () => `
  :where(${CJK_LANGS.map((lang) => `html:lang(${lang})`).join(', ')}) {
    widows: 1;
    orphans: 1;
  }
`;

export const getFootnoteStyles = () => `
  .duokan-footnote-content,
  .duokan-footnote-item {
    display: block !important;
  }

  body {
    padding: 1em !important;
    overflow-wrap: break-word;
  }

  a:any-link {
    text-decoration: none;
    padding: unset;
    margin: unset;
  }

  ol {
    margin: 0;
    padding: 0;
  }

  p, li, blockquote, dd {
    margin: unset !important;
    text-indent: unset !important;
  }

  div {
    margin: unset !important;
    padding: unset !important;
  }

  dt {
    font-weight: bold;
    line-height: 1.6;
  }

  .epubtype-footnote,
  aside[epub|type~="endnote"],
  aside[epub|type~="footnote"],
  aside[epub|type~="note"],
  aside[epub|type~="rearnote"] {
    display: block;
  }
`;

/**
 * Baseline stylesheet injected into every dictionary card's shadow root
 * (alongside any loose `.css` files imported with the bundle and any
 * `<link rel="stylesheet">` references resolved from the MDD).
 *
 * The seam exists so app-wide rules can be added in one place without
 * touching the provider code. Currently it ships:
 */
export const getDictStyles = (bg: string, fg: string, isDarkMode: boolean) => {
  void fg;
  return `
    a:empty {
      background-color: transparent;
      mix-blend-mode: multiply;
    }
    a img {
      mix-blend-mode: multiply;
    }
    div[data-dict-kind="mdict"] .entry_name {
      font-size: 1.2em;
      margin-block-start: 0.5em;
      margin-block-end: 0.5em;
    }
    div[data-dict-kind="mdict"] .juan_drop {
      ${isDarkMode ? `background-color: color-mix(in srgb, ${bg} 80%, #000);` : ''}
    }
  `;
};

const parseComputedRgb = (value: string) => {
  const m = value.match(/^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/);
  if (!m) return null;
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return {
    r,
    g,
    b,
    a: m[4] === undefined ? 1 : Number(m[4]),
    brightness: 0.299 * r + 0.587 * g + 0.114 * b,
  };
};

/**
 * Lift dictionary text colors that would vanish on the dark popup (#6618).
 *
 * Dictionaries are authored for a light page and set dark text colors in bundled CSS, embedded
 * `<style>`, inline styles or `<font color>`; reading computed colors covers all of them. A dark
 * color gets its perceived brightness mirrored (Y -> 255 - Y) by an equal shift on every channel,
 * which keeps its hue and the order of the dictionary's text shades. Text on a light box the
 * dictionary paints itself is left as authored.
 */
export const liftDarkTextColors = (root: Element) => {
  // The surface behind `root` is the popup's, found past a shadow root's host.
  const parentOf = (el: Element) => {
    const rootNode = el.getRootNode();
    return el.parentElement ?? (rootNode instanceof ShadowRoot ? rootNode.host : null);
  };
  let outerOnLight = false;
  for (let el = parentOf(root); el; el = parentOf(el)) {
    const bg = parseComputedRgb(getComputedStyle(el).backgroundColor);
    if (bg && bg.a > 0.5) {
      outerOnLight = bg.brightness >= 128;
      break;
    }
  }
  const onLightBox = new Map<Element, boolean>();
  const lifts: [HTMLElement, string][] = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    const style = getComputedStyle(el);
    const bg = parseComputedRgb(style.backgroundColor);
    const parentOnLight = el === root ? outerOnLight : !!onLightBox.get(el.parentElement!);
    const onLight = bg && bg.a > 0.5 ? bg.brightness >= 128 : parentOnLight;
    onLightBox.set(el, onLight);
    const fg = parseComputedRgb(style.color);
    if (!fg || onLight || fg.brightness >= 128) continue;
    const shift = Math.round(255 - 2 * fg.brightness);
    const [r, g, b] = [fg.r, fg.g, fg.b].map((c) => Math.min(255, c + shift));
    lifts.push([el as HTMLElement, `rgba(${r}, ${g}, ${b}, ${fg.a})`]);
  }
  // Write after reading so the loop doesn't force a style recalc per element.
  for (const [el, color] of lifts) el.style.setProperty('color', color, 'important');
};

const getTranslatedTextStyles = (viewSettings: ViewSettings) => {
  const {
    translationFont,
    translationFontStyle,
    translationFontSize,
    translationColor,
    translationOpacity,
  } = viewSettings;
  return [
    translationFont && `font-family: var(--${translationFont}) !important;`,
    translationFontStyle?.includes('italic') && 'font-style: italic !important;',
    translationFontStyle?.includes('bold') && 'font-weight: bold !important;',
    translationFontSize &&
      translationFontSize !== 1 &&
      `font-size: ${translationFontSize}em !important;`,
    translationColor && `color: ${translationColor} !important;`,
    translationOpacity < 1 && `opacity: ${translationOpacity} !important;`,
  ]
    .filter(Boolean)
    .join('\n    ');
};

const getTranslationStyles = (viewSettings: ViewSettings) => `
  .translation-source {
  }
  .translation-target {
  }
  /* The original is wrapped rather than erased so its CFIs stay resolvable;
     cfi-skip keeps the wrapper invisible to CFI indexing. */
  .translation-source-hidden {
    display: none !important;
  }
  .translation-target.hidden {
    display: none !important;
  }
  .translation-target-block {
    display: block !important;
    ${viewSettings.showTranslateSource ? 'margin: 0.5em 0 !important;' : ''}
    ${getTranslatedTextStyles(viewSettings)}
  }
  /* Translations a bilingual EPUB carries, as Immersive Translate exports
     them: the wrapper holds a <br> and then the translated text. */
  .immersive-translate-target-inner {
    ${getTranslatedTextStyles(viewSettings)}
  }
  ${viewSettings.hideEmbeddedTranslation ? '.immersive-translate-target-wrapper { display: none !important; }' : ''}
  .translation-target-toc {
    display: block !important;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`;

const getWarichuStyles = () => `
  /* Warichu (割注/夹注) — double-line inline annotation */
  .warichu-pending {
    display: inline;
    font-size: 0.5em;
    line-height: 1.1;
  }
  .warichu-chunk {
    display: inline-block;
    line-height: 1.1;
    font-size: 0.5em;
    text-indent: 0;
    vertical-align: middle !important;
    width: 1lh !important;
    /* In horizontal text that width is one character: keep room for all */
    min-inline-size: max-content !important;
    text-align: center !important;
  }
  .warichu-chunk .warichu-line {
    display: inline;
  }
  .warichu-open,
  .warichu-close {
    display: inline;
    font-size: 0.5em;
    vertical-align: middle;
    line-height: 1.1;
  }
`;

// Word Lens gloss <rt> styling is user-configurable: the font size (relative to
// the word, in em) and the color. An empty color keeps the default muted,
// theme-adaptive look (inherit + 0.7 opacity); a set color paints at full opacity.
const getRubyStyles = (viewSettings: ViewSettings) => {
  const fontSize = viewSettings.wordLensGlossFontSize || 0.5;
  const color = viewSettings.wordLensGlossColor || '';
  return `
  rt {
    user-select: none;
    -webkit-user-select: none;
  }
  rp {
    display: none !important;
  }
  /* Keep each glossed word as a single line-level unit and center it under its
     hint (#7880): Chromium 128+ makes <ruby> line-breakable, which splits words
     and hints across lines under overflow-wrap: break-word. */
  ruby.wl-gloss {
    cursor: help;
    white-space: nowrap;
    ruby-align: center;
  }
  /* Chromium centers a word under a wider hint by moving the last glyph of the
     word's first letter right. When that letter is a base and a combining mark
     (Bitter draws ī as ı + U+0304), the mark leaves its base behind (#7880). An
     empty box ahead of the word takes that space instead. Legacy WebKit, which
     has no ruby-align, would lose the hint's overhang into the space before
     the word, so it is left out. */
  @supports (ruby-align: center) {
    ruby.wl-gloss::before {
      content: '';
    }
  }
  ruby.wl-gloss > rt {
    font-size: ${fontSize}em;
    line-height: 1.1;
    ${color ? `color: ${color};\n    opacity: 1;` : 'opacity: 0.7;'}
    font-weight: normal;
    text-align: center;
  }
`;
};

export interface ThemeCode {
  bg: string;
  fg: string;
  primary: string;
  palette: Palette;
  isDarkMode: boolean;
}

export const getThemeCode = () => {
  let themeMode = 'auto';
  let themeColor = 'default';
  let systemIsDarkMode = false;
  let ambientIsDarkMode = false;
  let customThemes: CustomTheme[] = [];
  if (typeof window !== 'undefined') {
    themeColor = localStorage.getItem('themeColor') || getDefaultThemeColor();
    themeMode = localStorage.getItem('themeMode') || 'auto';
    systemIsDarkMode = localStorage.getItem('systemIsDarkMode') === 'true';
    ambientIsDarkMode = readStoredAmbientIsDarkMode(
      localStorage.getItem('ambientIsDarkMode'),
      systemIsDarkMode,
    );
    customThemes = JSON.parse(localStorage.getItem('customThemes') || '[]');
  }
  const isDarkMode =
    themeMode === 'dark' ||
    (themeMode === 'auto' && systemIsDarkMode) ||
    (themeMode === 'ambient' && ambientIsDarkMode);
  let currentTheme = themes.find((theme) => theme.name === themeColor);
  if (!currentTheme) {
    const customTheme = customThemes.find((theme) => theme.name === themeColor);
    if (customTheme) {
      currentTheme = {
        name: customTheme.name,
        label: customTheme.label,
        colors: {
          light: generateLightPalette(customTheme.colors.light),
          dark: generateDarkPalette(customTheme.colors.dark),
        },
      };
    }
  }
  if (!currentTheme) currentTheme = themes[0];
  const defaultPalette = isDarkMode ? currentTheme!.colors.dark : currentTheme!.colors.light;
  return {
    bg: defaultPalette['base-100'],
    fg: defaultPalette['base-content'],
    primary: defaultPalette.primary,
    palette: defaultPalette,
    isDarkMode,
  } as ThemeCode;
};

export const getStyles = (
  viewSettings: ViewSettings,
  themeCode?: ThemeCode,
  customFonts: CustomFont[] = [],
  isFootnote = false,
) => {
  if (!themeCode) {
    themeCode = getThemeCode();
  }
  const pageLayoutStyles = scaleFontRelativeLengths(
    getPageLayoutStyles(
      viewSettings.marginTopPx,
      viewSettings.marginRightPx,
      viewSettings.marginBottomPx,
      viewSettings.marginLeftPx,
      1.0,
      viewSettings.writingMode!,
      viewSettings.vertical!,
      viewSettings.useBookLayout,
    ),
  );
  const paragraphLayoutStyles = viewSettings.useBookLayout
    ? ''
    : scaleFontRelativeLengths(
        getParagraphLayoutStyles(
          viewSettings.overrideLayout!,
          viewSettings.paragraphMargin!,
          viewSettings.lineHeight!,
          viewSettings.wordSpacing!,
          viewSettings.letterSpacing!,
          viewSettings.textIndent!,
          viewSettings.fullJustification!,
          viewSettings.hyphenation!,
          viewSettings.vertical!,
          viewSettings.writingMode!,
        ),
      );
  const fontStyles = getFontStyles(
    viewSettings.serifFont!,
    viewSettings.sansSerifFont!,
    viewSettings.monospaceFont!,
    viewSettings.defaultFont!,
    viewSettings.defaultCJKFont!,
    getBaseFontSize(viewSettings),
    viewSettings.minimumFontSize!,
    viewSettings.fontWeight!,
    viewSettings.overrideFont!,
    viewSettings.ignorePublisherFonts ?? [],
    viewSettings.fallbackFonts,
  );
  const textThicknessStyles = getTextThicknessStyles('body', viewSettings.textThickness);
  // Inline `@font-face` rules for the caller-supplied custom fonts so
  // they ship to the iframe synchronously with the rest of the
  // stylesheet. Paginator injects this CSS into the iframe `<style>`
  // before the 'load' event fires, so the first paint already resolves
  // the configured font instead of falling back to serif/sans-serif and
  // visibly swapping a moment later. Blob URLs are already in memory, so
  // no network round-trip happens here.
  const customFontFaces = getCustomFontFaces(customFonts);
  const colorStyles = getColorStyles(
    viewSettings.overrideColor!,
    viewSettings.invertImgColorInDark!,
    themeCode,
    viewSettings.backgroundTextureId,
    viewSettings.isEink,
    isFootnote,
    !!viewSettings.transparentImageBackground,
  );
  const translationStyles = getTranslationStyles(viewSettings);
  const warichuStyles = getWarichuStyles();
  const rubyStyles = getRubyStyles(viewSettings);
  const cjkLineFlowStyles = getCJKLineFlowStyles();
  const dialogueStyles = isDialogueHighlightActive(viewSettings)
    ? getDialogueHighlightStyles(viewSettings, themeCode)
    : '';
  const userStylesheet = viewSettings.userStylesheet!;
  // The `@namespace` declaration must lead the stylesheet: a `@namespace` rule
  // placed after any style or `@font-face` rule is invalid and silently ignored,
  // which drops the namespaced `aside[epub|type~="footnote"]` selector and lets
  // the footnote aside's border show as a stray horizontal line (#4438). Keep it
  // ahead of the inlined custom `@font-face` rules.
  const epubNamespace = `@namespace epub "http://www.idpf.org/2007/ops";`;
  return `${epubNamespace}\n${customFontFaces}\n${pageLayoutStyles}\n${paragraphLayoutStyles}\n${cjkLineFlowStyles}\n${fontStyles}${textThicknessStyles}\n${colorStyles}\n${dialogueStyles}\n${translationStyles}\n${warichuStyles}\n${rubyStyles}\n${userStylesheet}`;
};

// Build a CSS chunk of `@font-face` rules for the given user custom
// fonts. The caller (a reader component) owns the font store and passes
// in the loaded fonts, keeping this util free of store dependencies.
// Fonts without a blob URL are skipped; createFontCSS throws when the
// blob URL is unset, so the inner try/catch keeps a single bad font from
// breaking the whole stylesheet.
const getCustomFontFaces = (fonts: CustomFont[]): string =>
  fonts
    .filter((font) => !!font.blobUrl)
    .map((font) => {
      try {
        return createFontCSS(font);
      } catch {
        return '';
      }
    })
    .join('\n');

export const applyTranslationStyle = (viewSettings: ViewSettings) => {
  const styleId = 'translation-style';

  const existingStyle = document.getElementById(styleId);
  if (existingStyle) {
    existingStyle.remove();
  }

  const styleElement = document.createElement('style');
  styleElement.id = styleId;
  styleElement.textContent = getTranslationStyles(viewSettings);

  document.head.appendChild(styleElement);
};

// Override Book Font in one font's menu (#7276): a list naming its generic is
// wrapped as `var(--book-serif, Palatino, serif)`. --book-serif is only defined
// while that category's switch is on, so until then the book's list applies.
const wrapPublisherFonts = (families: string, rewriteGenerics = false) => {
  // Strings, comments and escapes are indivisible; commas inside functions
  // also belong to the current family. Use the same tokens for detection and
  // replacement so quoted names and comment text stay byte-for-byte intact.
  const tokens =
    families.match(
      /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\(?:[0-9a-fA-F]{1,6}\s?|[^\n\r\f])|[\w-]+|\s+|[^\s]/g,
    ) ?? [];
  const generics = new Set<string>();
  let depth = 0;
  let start = 0;
  const finishFamily = (end: number) => {
    const names: number[] = [];
    for (let i = start; i < end; i++) {
      if (!/^\s+$|^\/\*/.test(tokens[i]!)) names.push(i);
    }
    const index = names[0];
    if (
      names.length === 1 &&
      index !== undefined &&
      /^(serif|sans-serif|monospace)$/i.test(tokens[index]!)
    ) {
      const name = tokens[index]!.toLowerCase();
      generics.add(name);
      if (rewriteGenerics) tokens[index] = `var(--${name}, ${name})`;
    }
  };
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === '(') depth++;
    else if (tokens[i] === ')') depth--;
    else if (tokens[i] === ',' && depth === 0) {
      finishFamily(i);
      start = i + 1;
    }
  }
  finishFamily(tokens.length);
  if (!generics.size) return families;
  const rewritten = tokens.join('');
  const list = rewritten.trim();
  const lead = rewritten.slice(0, rewritten.indexOf(list));
  const wrapped = [...generics].reduceRight(
    (fallback, name) => `var(--book-${name}, ${fallback})`,
    list,
  );
  return lead + wrapped + rewritten.slice(lead.length + list.length);
};

const FONT_SIZE =
  /^(?:(?:\d+(?:\.\d+)?|\.\d+)(?:[a-z]+|%)|x*-?(?:small|large)|medium|smaller|larger|calc\([^\s/]*\))$/i;

// In a `font` shorthand the family list comes last, after the size and an
// optional `/line-height`, e.g. `font: italic 1em/1.2 Palatino, serif`.
const wrapFontShorthand = (match: string, prefix: string, value: string) => {
  const [main = '', ...important] = value.split('!');
  const words = [...main.matchAll(/[^\s/]+|\//g)];
  const size = words.findIndex((word) => FONT_SIZE.test(word[0]));
  if (size < 0) return match;
  const start = words[words[size + 1]?.[0] === '/' ? size + 3 : size + 1]?.index;
  if (start === undefined) return match;
  const wrapped = wrapPublisherFonts(main.slice(start));
  return [prefix + main.slice(0, start) + wrapped, ...important].join('!');
};

const FONT_SHORTHAND_REGEX = /((?:^|[\s;{])font\s*:)([^;{}]*)/gi;

const wrapFontFamily = (_match: string, prefix: string, families: string) =>
  prefix + wrapPublisherFonts(families);

// The generic that is the browser's standard font, the one it draws text in when
// none of the named fonts are there: sans-serif on Android, serif in most others.
// CSS has no name for it. Measured once.
let standardFont: string | undefined;
const getStandardFont = () => {
  if (standardFont) return standardFont;
  const context = document.createElement('canvas').getContext('2d');
  const width = (family: string) => {
    if (!context) return 0;
    context.font = `40px ${family}`;
    return context.measureText('Latin abc').width;
  };
  standardFont = width('no-such-font') === width('serif') ? 'serif' : 'sans-serif';
  return standardFont;
};

/**
 * Put the reader's fallback fonts after each font list of a book, for the
 * characters that its own fonts lack. The standard font goes before them where
 * the list has no generic: the browser uses it only after the whole list, so
 * they would draw all the text of a font that isn't there. --fallback-fonts
 * starts with a comma (see getFontStyles).
 *
 * A value that can't take another font (`inherit`, `caption`, an invalid name)
 * is kept: with var() in it, it would win the cascade and then fail. So are
 * @font-face, which can't contain var(), and strings and comments.
 */
export const addFallbackFonts = (css: string, { fallbackFonts }: ViewSettings) => {
  if (!fallbackFonts?.length) return css;
  return css.replace(
    /@font-face[^{}]*{[^}]*}|\/\*[\s\S]*?\*\/|"[^"\n]*"|'[^'\n]*'|((?:^|[\s;{])(font(?:-family)?)\s*:)([^;{}!]*)/gi,
    (match: string, prefix?: string, property = '', value = '') => {
      const list = value.trimEnd();
      if (!prefix || list.includes('--fallback-fonts')) return match;
      if (!CSS.supports(property, `${list}, serif`)) return match;
      // wrapPublisherFonts has wrapped the lists with the other generics.
      const hasGeneric = /var\(--book-|\b(?:cursive|fantasy|system-ui)$/i.test(list);
      const standard = hasGeneric ? '' : `, ${getStandardFont()}`;
      return `${prefix}${list}${standard} var(--fallback-fonts, )${value.slice(list.length)}`;
    },
  );
};

// Android WebView applies the system font size as a text zoom (#7972): it
// grows the computed font-size and line-height by this factor, while em and
// rem lengths keep resolving against the declared size, so `text-indent: 2em`
// renders as 2/F characters. Measured once from the computed size of a probe,
// which no stylesheet can override; 1 off Android and at the default size.
let textZoom: number | undefined;
export const getTextZoom = () => {
  if (textZoom !== undefined) return textZoom;
  if (getOSPlatform() !== 'android' || typeof document === 'undefined' || !document.body) return 1;
  const probe = document.createElement('span');
  probe.style.setProperty('font-size', '100px', 'important');
  document.body.append(probe);
  const zoom = parseFloat(getComputedStyle(probe).fontSize) / 100;
  probe.remove();
  textZoom = zoom > 0 && Math.abs(zoom - 1) >= 0.01 ? zoom : 1;
  return textZoom;
};

// font-size, line-height and the `font` shorthand are left out: the zoom
// already scales them. So are custom properties, whose consumer may be one of
// those. A number glued to a name (`--gap2em`, `slide2em`) is not a length, so
// the match needs a non-name character in front of it.
const FONT_RELATIVE_LENGTH = /(^|[^\w.-])([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(rem|em)\b/gi;
const FONT_METRIC_PROPS =
  /^(?:font-size|font|line-height|-webkit-text-size-adjust|text-size-adjust)$/i;

/**
 * Multiply the em/rem lengths in CSS by the text zoom, so they keep their
 * size relative to the zoomed glyphs. A no-op when the zoom is 1. Comments,
 * strings, url() and at-rule preludes are parked first, so a `2em` in text or
 * in `@media (min-width: 30em)` is never rewritten. The variable marks a value
 * as scaled, so a repeated transform (#5277) leaves it alone; it is never set,
 * and its fallback carries the factor.
 */
const scaleFontRelativeLengths = (css: string) => {
  const zoom = getTextZoom();
  if (zoom === 1) return css;

  const parked: string[] = [];
  const masked = css.replace(
    /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)|@[\w-]+[^{;]*/gi,
    (token) => `READEST_LEN_${parked.push(token) - 1}_PLACEHOLDER`,
  );
  const scaled = masked.replace(
    /(^|[{\s;])([\w-]+)(\s*:\s*)([^;{}]*)/gi,
    (match, prefix: string, prop: string, sep: string, value: string) => {
      if (FONT_METRIC_PROPS.test(prop) || prop.startsWith('--')) return match;
      if (value.includes('--readest-font-scale')) return match;
      const rewritten = value.replace(
        FONT_RELATIVE_LENGTH,
        (len, before: string, number: string, unit: string) =>
          parseFloat(number) === 0
            ? len
            : `${before}calc(${number}${unit} * var(--readest-font-scale, ${zoom}))`,
      );
      return rewritten === value ? match : prefix + prop + sep + rewritten;
    },
  );
  return scaled.replace(/READEST_LEN_(\d+)_PLACEHOLDER/g, (_, i: string) => parked[+i]!);
};

// A book's `color: … !important` reads --override-text-color first, which
// getStyles sets only while Override Book Color is on in a dark theme (#8697).
// Unset, the book's own color is the fallback, so only a color the engine
// parses is wrapped: one it drops stays dropped. A block that pins its
// background with !important keeps its text color too, as the override can't
// change that background. A wrapped value is skipped, so a second pass
// changes nothing.
const PINNED_BACKGROUND = /(?:^|[\s;])background(?:-color)?\s*:[^;!]*!\s*important/i;
const KEPT_COLOR =
  /^(?:inherit|initial|unset|revert|revert-layer|currentcolor|transparent)$|^var\(--override-text-color\b/i;
export const wrapImportantColors = (css: string) =>
  css.replace(/[^{}]+/g, (block) =>
    PINNED_BACKGROUND.test(block)
      ? block
      : block.replace(
          /(^|[\s;])color\s*:\s*([^;!]+?)\s*!\s*important/gi,
          (decl: string, before: string, value: string) =>
            KEPT_COLOR.test(value) || !CSS.supports('color', value)
              ? decl
              : `${before}color: var(--override-text-color, ${value}) !important`,
        ),
  );

// `style` attributes don't pass through transformStylesheet.
export const transformInlineFonts = (css: string) =>
  scaleFontRelativeLengths(
    css
      .replace(/(font-family\s*:)([^;{}!]*)/gi, wrapFontFamily)
      .replace(FONT_SHORTHAND_REGEX, wrapFontShorthand),
  );

export const transformStylesheet = (
  css: string,
  vw: number,
  vh: number,
  vertical: boolean,
  isFixedLayout = false,
) => {
  // Fixed-layout pages are authored against their own viewport: rescaling font
  // sizes, resolving vw/vh against the reader viewport or repainting colors
  // breaks the authored page. Leave them exactly as the book wrote them (#5649).
  if (isFixedLayout) return css;

  const isMobile = ['ios', 'android'].includes(getOSPlatform());
  const fontScale = isMobile ? 1.25 : 1;
  const isInlineStyle = !css.includes('{');
  const ruleRegex = /([^{]+)({[^}]+})/g;
  css = css.replace(ruleRegex, (match, selector, block) => {
    const hasTextAlignCenter = /text-align\s*:\s*center\s*[;$]/.test(block);
    const hasTextIndentZero = /text-indent\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?\s*[;$]/.test(block);

    // Only the zero indent is pinned, so centered text isn't pushed off center
    // by the Paragraph Indent override. The centering itself is kept by
    // keepTextAlignment; making it !important here would beat a more specific
    // author rule that left-aligns the element (#6723).
    if (hasTextAlignCenter && hasTextIndentZero) {
      block = block.replace(
        /(text-indent\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?)(\s*;|\s*$)/g,
        '$1 !important$2',
      );
      return selector + block;
    }
    return match;
  });

  // Extra Thickness has the text inherit a stroke under its glyphs (#9014). Text
  // that the book outlines keeps the default order, unless the book sets one.
  // Only where a declaration starts, not in a condition, a string or a comment.
  css = css.replace(/[^{}]+/g, (block) =>
    block.includes('paint-order')
      ? block
      : block.replace(
          /((?:^|;)(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/)*)(-webkit-text-stroke(?:-width)?\s*:)|\/\*(?:[^*]|\*(?!\/))*\*\/|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g,
          (match, start, declaration) =>
            declaration ? `${start}paint-order: normal; ${declaration}` : match,
        ),
  );

  // Clip nowrapped elements along the line, so a long line can't spill past
  // the column. The other axis stays visible: clipping it cut off whatever
  // rises above the line box, like a top-aligned footnote icon (#6797). A rule
  // that sizes its own box keeps the clip on both axes.
  const lineClip = vertical ? 'overflow-y: clip !important;' : 'overflow-x: clip !important;';
  css = css.replace(ruleRegex, (match, selector, block) => {
    const hasWhiteSpaceNowrap = /white-space\s*:\s*nowrap\s*[;$]/.test(block);
    if (hasWhiteSpaceNowrap) {
      if (!/overflow\s*:/.test(block)) {
        const sizesBox = /(?:^|[;{\s])(?:max-)?height\s*:|line-clamp\s*:/.test(block);
        const clip = sizesBox ? 'overflow: clip !important;' : lineClip;
        block = block.replace(/}$/, ` ${clip} }`);
      }
      return selector + block;
    }
    return match;
  });

  if (isInlineStyle) {
    const hasPageBreakAfterAlways = /page-break-after\s*:\s*always\s*[;]?/.test(css);
    if (hasPageBreakAfterAlways && !/margin-bottom\s*:/.test(css)) {
      css = css.replace(/;?\s*$/, '') + '; margin-bottom: calc(var(--available-height) * 1px)';
    }
  } else {
    css = css.replace(ruleRegex, (match, selector, block) => {
      const hasPageBreakAfterAlways = /page-break-after\s*:\s*always\s*[;$]/.test(block);
      if (hasPageBreakAfterAlways) {
        if (!/margin-bottom\s*:/.test(block)) {
          block = block.replace(/}$/, ' margin-bottom: calc(var(--available-height) * 1px); }');
        }
        return selector + block;
      }
      return match;
    });
  }

  // Process duokan-bleed. A book can follow its bleed rule with geometry tuned
  // to Duokan's page padding for the same selector (`width: 116% !important;
  // margin-left: -8% !important`). Being later, that rule won the tie and the
  // box hung past its column onto the next page, so the bleed's side geometry
  // is repeated at the end of every later rule for the selector. Its top and
  // bottom stay the book's: they don't reach another column. An at-rule
  // opening or closing (`@` or `}` in the captured selector) starts a new
  // scope, so a bleed under `@media print` never reaches a screen rule.
  const bleedSides = new Map<string, string>();
  css = css.replace(ruleRegex, (_, selector: string, block: string) => {
    if (vertical) return selector + block;

    const key = selector.trim();
    const scopeChanged = /[@}]/.test(selector);
    if (scopeChanged) bleedSides.clear();
    if (!/duokan-bleed\s*:/.test(block)) {
      const sides = bleedSides.get(key);
      return selector + (sides ? block.replace(/}$/, `;${sides} }`) : block);
    }

    const directions: string[] = [];
    let hasBleed = false;
    let sides = '';
    for (const dir of ['top', 'bottom', 'left', 'right']) {
      const bleedRegex = new RegExp(`duokan-bleed\\s*:\\s*[^;]*${dir}[^;]*;`);
      const marginRegex = new RegExp(`margin-${dir}\\s*:`);
      if (bleedRegex.test(block) && !marginRegex.test(block)) {
        hasBleed = true;
        directions.push(dir);
        const margin = ` margin-${dir}: calc(-1 * var(--page-margin-${dir})) !important;`;
        block = block.replace(/}$/, `${margin} }`);
        if (dir === 'left' || dir === 'right') sides += margin;
      }
    }
    if (hasBleed) {
      if (!/position\s*:/.test(block)) {
        block = block.replace(/}$/, ' position: relative !important; }');
      }
      if (!/overflow\s*:/.test(block)) {
        block = block.replace(/}$/, ' overflow: hidden !important; }');
      }
      if (!/display\s*:/.test(block)) {
        block = block.replace(/}$/, ' display: flow-root !important; }');
      }
      if (directions.includes('left') && directions.includes('right')) {
        const width =
          ' width: calc(var(--full-width) * 1px) !important;' +
          ' min-width: calc(var(--full-width) * 1px) !important;' +
          ' max-width: calc(var(--full-width) * 1px) !important;';
        block = block.replace(/}$/, `${width} }`);
        sides += width;
      }
      if (directions.includes('top') && directions.includes('bottom')) {
        block = block
          .replace(/}$/, ' height: calc(var(--full-height) * 1px) !important; }')
          .replace(/}$/, ' min-height: calc(var(--full-height) * 1px) !important; }')
          .replace(/}$/, ' max-height: calc(var(--full-height) * 1px) !important; }');
      }
      if (sides && !scopeChanged) bleedSides.set(key, sides);
    }
    return selector + block;
  });

  // Fixed-attachment backgrounds anchor to the iframe viewport, which the
  // paginator lays out as one huge multi-column strip and moves with
  // transforms, so the image lands far from its element and Blink smears the
  // text painted over it (#5711). Inside a transformed subtree the spec
  // demands scroll behavior anyway, so rewrite fixed to scroll. url() tokens
  // are masked across the sheet before the declaration split: an unquoted
  // data URI may contain semicolons that would end the declaration match
  // early, and a quoted url may contain closing parens or the word fixed.
  // Remaining function tokens (var(), gradients) are masked per value so a
  // custom property like var(--fixed) is not rewritten either.
  const urlTokens: string[] = [];
  css = css.replace(/url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, (url) => {
    urlTokens.push(url);
    return `READEST_URL_${urlTokens.length - 1}_PLACEHOLDER`;
  });
  css = css.replace(
    /((?:^|[{;\s])background(?:-attachment)?\s*:)([^;{}]*)/gi,
    (match, prop: string, value: string) => {
      if (!/\bfixed\b/i.test(value)) return match;
      const fns: string[] = [];
      const masked = value.replace(/[\w-]*\([^)]*\)/g, (fn) => {
        fns.push(fn);
        return `READEST_FN_${fns.length - 1}_PLACEHOLDER`;
      });
      const rewritten = masked.replace(/\bfixed\b/gi, 'scroll');
      return prop + rewritten.replace(/READEST_FN_(\d+)_PLACEHOLDER/g, (_, i) => fns[+i]!);
    },
  );
  css = css.replace(/READEST_URL_(\d+)_PLACEHOLDER/g, (_, i) => urlTokens[+i]!);

  // Books authored for Duokan fake full-bleed bands with negative horizontal
  // margins sized to Duokan's fixed 2em page padding. Columns are not clipped,
  // so any overhang past the column box paints onto the adjacent page (#5711).
  // Duokan's layout does not exist here, so drop the trick: zero each
  // horizontal margin whose resolved value is negative on rules that also
  // paint a background (hanging indents keep their layout). The band stops at
  // the column edge instead of full-bleeding, the same rendering the issue
  // reporter picked as their custom-CSS workaround.
  if (!vertical) {
    css = css.replace(ruleRegex, (match, selector, block: string) => {
      const bgValues = [
        ...block.matchAll(/(?:^|[^-a-z])background(?:-color|-image)?\s*:\s*([^;!}]+)/gi),
      ].map((m) => m[1]!.trim());
      const paints = bgValues.some(
        (v) =>
          !/^(?:none|transparent)$/i.test(v) &&
          !/^(?:rgba|hsla)\([^)]*[,\s]0(?:\.0+)?\s*\)$/i.test(v),
      );
      if (!paints) return match;
      // Resolve each side's final value in declaration order; the shorthand
      // sets both sides. !important precedence between declarations of the
      // same block is ignored: getting it wrong can only leave an authored
      // negative margin in place, never break a valid layout.
      let left = '';
      let right = '';
      for (const decl of block.matchAll(/(?:^|[^-a-z])margin(-left|-right)?\s*:\s*([^;!}]+)/gi)) {
        const side = decl[1];
        const value = decl[2]!.trim();
        if (side === '-left') {
          left = value;
        } else if (side === '-right') {
          right = value;
        } else {
          // calc()/var() shorthands are too ambiguous to split on whitespace
          if (value.includes('(')) continue;
          const parts = value.split(/\s+/);
          if (parts.length < 1 || parts.length > 4) continue;
          const [top, r = top!, , l = r] = parts;
          right = r!;
          left = l;
        }
      }
      const overrides =
        (left.startsWith('-') ? ' margin-left: 0 !important;' : '') +
        (right.startsWith('-') ? ' margin-right: 0 !important;' : '');
      if (!overrides) return match;
      return selector + block.replace(/}$/, `${overrides} }`);
    });
  }

  // unset font-family for body when set to serif or sans-serif
  css = css.replace(ruleRegex, (_, selector, block) => {
    if (/\bbody\b/i.test(selector)) {
      const hasSerifFont = /font-family\s*:\s*serif\s*(?:;|\}|$)/.test(block);
      const hasSansSerifFont = /font-family\s*:\s*sans-serif\s*(?:;|\}|$)/.test(block);
      if (hasSerifFont) {
        block = block.replace(/font-family\s*:\s*serif\s*(;|\}|$)/gi, 'font-family: unset$1');
      }
      if (hasSansSerifFont) {
        block = block.replace(/font-family\s*:\s*sans-serif\s*(;|\}|$)/gi, 'font-family: unset$1');
      }
    }
    return selector + block;
  });

  // clip hardcoded pixel widths to available width when they exceed viewport
  css = css.replace(ruleRegex, (match, selector, block) => {
    const widthMatch = /(?:^|[^a-z-])width\s*:\s*(\d+(?:\.\d+)?)px/.exec(block);
    const pxWidth = widthMatch ? parseFloat(widthMatch[1] ?? '0') : 0;
    if (pxWidth > vw && !/max-width\s*:/.test(block)) {
      block = block.replace(
        /}$/,
        ' width: 100%; max-width: calc(var(--available-width) * 1px); box-sizing: border-box; }',
      );
      return selector + block;
    }
    return match;
  });

  // Width and height media features inside a section are evaluated against the
  // iframe, and the paginator sizes that iframe to the whole multi-column strip
  // rather than to a page. A two-page section makes the strip twice as wide, so
  // the IDPF sample's `(max-width: 480px)` block flips on the page count it is
  // itself deciding (#6038). Resolve them against the reader's own viewport,
  // the same thing the vw/vh rewrite below does and for the same reason.
  // `(orientation: ...)` is the same trap, but the reading area can turn while
  // the book is open, so it is left for applyOrientationMedia to resolve on the
  // parsed sheets. The rewrite is confined to the prelude, between `@media` and
  // the `{` that opens its block, so the same literal in a declaration value or
  // an attribute selector is left as the book wrote it.
  const always = '(min-width: 0px)';
  const never = '(min-width: 999999px)';
  // Park quoted values first, the same way the url() pass above does, so an
  // at-rule quoted inside a declaration is never mistaken for a real prelude.
  const quoted: string[] = [];
  css = css.replace(/"[^"\n]*"|'[^'\n]*'/g, (value) => {
    quoted.push(value);
    return `READEST_STR_${quoted.length - 1}_PLACEHOLDER`;
  });
  css = css.replace(/@media[^{]*/gi, (prelude) =>
    prelude.replace(
      /\(\s*(min|max)-(width|height)\s*:\s*([^)]+?)\s*\)/gi,
      (feature, bound: string, axis: string, length: string) => {
        // Only lengths that are already px can be resolved without guessing at
        // the book's root font size; anything else keeps the authored feature.
        const px = /^(\d*\.?\d+)(?:px)?$/.exec(length);
        if (!px) return feature;
        const viewport = axis.toLowerCase() === 'width' ? vw : vh;
        const bounds = parseFloat(px[1]!);
        return (bound.toLowerCase() === 'min' ? viewport >= bounds : viewport <= bounds)
          ? always
          : never;
      },
    ),
  );
  // A section iframe spans its own columns, so its native vw/vh can depend
  // on the number of pages. Resolve declaration values against the reader.
  // Whole tokens are matched, so a name like `.a-10vw` is left alone (the web
  // build rejects lookbehind, which older iOS WebViews cannot parse). The calc
  // has no spaces so a `font` shorthand still reads it as one size token.
  const viewportLength = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(vw|vh)$/i;
  const tokens = /url\([^)]*\)|\/\*[\s\S]*?\*\/|[\w.+-]+/gi;
  const resolveLength = (token: string, inCondition: boolean) => {
    const length = viewportLength.exec(token);
    if (!length) return token;
    const axis = length[2]!.toLowerCase();
    const unit = (axis === 'vw' ? vw : vh) / 100;
    return inCondition
      ? `${Number(length[1]) * unit}px`
      : `calc(${length[1]}*var(--readest-${axis},${unit}px))`;
  };
  if (/\d(?:vw|vh)/i.test(css)) {
    css = css.replace(
      new RegExp(`@(?:media|supports|container|import)\\b[^{;]*|${tokens.source}`, 'gi'),
      (token) =>
        // At-rule conditions cannot read CSS custom properties.
        token.startsWith('@')
          ? token.replace(tokens, (word) => resolveLength(word, true))
          : resolveLength(token, false),
    );
  }
  css = css.replace(/READEST_STR_(\d+)_PLACEHOLDER/g, (_, i) => quoted[+i]!);

  // replace absolute font sizes with rem units
  // replace vw and vh as they cause problems with layout
  // replace hardcoded colors
  css = css
    .replace(/font-size\s*:\s*xx-small/gi, 'font-size: 0.6rem')
    .replace(/font-size\s*:\s*x-small/gi, 'font-size: 0.75rem')
    .replace(/font-size\s*:\s*small/gi, 'font-size: 0.875rem')
    .replace(/font-size\s*:\s*medium/gi, 'font-size: 1rem')
    .replace(/font-size\s*:\s*large/gi, 'font-size: 1.2rem')
    .replace(/font-size\s*:\s*x-large/gi, 'font-size: 1.5rem')
    .replace(/font-size\s*:\s*xx-large/gi, 'font-size: 2rem')
    .replace(/font-size\s*:\s*xxx-large/gi, 'font-size: 3rem')
    .replace(/font-size\s*:\s*(\d+(?:\.\d+)?)px/gi, (_, px) => {
      const rem = parseFloat(px) / fontScale / 16;
      return `font-size: ${rem}rem`;
    })
    .replace(/font-size\s*:\s*(\d+(?:\.\d+)?)pt/gi, (_, pt) => {
      const rem = parseFloat(pt) / fontScale / 12;
      return `font-size: ${rem}rem`;
    })
    .replace(/font-size\s*:\s*(\d*\.?\d+)(px|rem|em|%)?/gi, (_, size, unit = 'px') => {
      return `font-size: max(${size}${unit}, var(--min-font-size, 8px))`;
    })
    // remove no-op backdrop-filter: brightness(100%); see #3895
    .replace(/backdrop-filter\s*:\s*brightness\(100%\)\s*[;]?/gi, '')
    .replace(/([\s;])-webkit-user-select\s*:\s*none/gi, '$1-webkit-user-select: unset')
    .replace(/([\s;])-moz-user-select\s*:\s*none/gi, '$1-moz-user-select: unset')
    .replace(/([\s;])-ms-user-select\s*:\s*none/gi, '$1-ms-user-select: unset')
    .replace(/([\s;])-o-user-select\s*:\s*none/gi, '$1-o-user-select: unset')
    .replace(/([\s;])user-select\s*:\s*none/gi, '$1user-select: unset')
    // Point the generic families at the user's per-category font choice, so a
    // book that asks for `serif` gets the configured serif chain (which also
    // carries the CJK font) instead of the platform default.
    //
    // Only a list item that IS the bare keyword may be rewritten. Matching the
    // word anywhere in the declaration also hit the book's own family names:
    // `font-family: Source Han Serif CN` became `Source Han var(--serif, serif) CN`,
    // and since CSS descriptors cannot contain var() the engine dropped the
    // whole @font-face rule, detaching the book's only reference to its
    // embedded font (readest#6047).
    //
    // Parking the keyword inside the var() fallback also makes this idempotent:
    // a stylesheet can be handed to this transform more than once, and a second
    // pass no longer sees a bare generic to rewrite into
    // `var(--var(--serif, serif), serif)` (readest#5277).
    .replace(/(font-family\s*:\s*)([^;{}]*)/gi, (_match: string, prefix: string, value: string) => {
      const important = /\s*!\s*important\s*$/i.exec(value);
      const families = important ? value.slice(0, important.index) : value;
      return prefix + wrapPublisherFonts(families, true) + (important ? important[0] : '');
    })
    .replace(/([\s;])font-weight\s*:\s*normal/gi, '$1font-weight: var(--font-weight)')
    // Unset on a light page (see replaceBlackText), --black-text-color falls back
    // to the book's black. The whole hex value has to match, or `#000` would also
    // match the start of `#0000FF` (#6858).
    .replace(
      /([\s;])color\s*:\s*(black|#(?:000f?|000000(?:ff)?)(?![0-9a-f])|rgb\(0,\s*0,\s*0\))/gi,
      '$1color: var(--black-text-color, $2)',
    );
  css = wrapImportantColors(css);

  const { isDarkMode, bg } = getThemeCode();
  if (isDarkMode) {
    css = css.replace(ruleRegex, (match, selector, block) => {
      const rewritten = block.replace(
        /background(-color)?\s*:\s*([^;!}]+)(\s*!important)?(?=\s*[;!}])/gi,
        (decl: string, _prop: string, value: string, important?: string) => {
          const raw = value.trim().split(/\s+/)[0] ?? '';
          if (!isLightCssColor(raw)) return decl;
          return `background-color: ${bg}${important ?? ''}`;
        },
      );
      return rewritten === block ? match : selector + rewritten;
    });
  }

  // Last, so the passes above still read the lengths the book wrote, such as
  // a band's negative margin (#5711).
  return scaleFontRelativeLengths(css.replace(FONT_SHORTHAND_REGEX, wrapFontShorthand));
};

export const applyThemeModeClass = (document: Document, isDarkMode: boolean) => {
  document.body.classList.remove('theme-light', 'theme-dark');
  document.body.classList.add(isDarkMode ? 'theme-dark' : 'theme-light');
};

export const applyScrollModeClass = (document: Document, isScrollMode: boolean) => {
  document.body.classList.remove('scroll-mode', 'paginated-mode');
  document.body.classList.add(isScrollMode ? 'scroll-mode' : 'paginated-mode');
};

// A prefixed attribute name, e.g. the `epub:type` of `epub:type="chapter"`.
const PREFIXED_ATTR_REGEX = /^([A-Za-z_][\w.-]*):([A-Za-z_][\w.-]*)$/;
const EPUB_OPS_NAMESPACE = 'http://www.idpf.org/2007/ops';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';

/**
 * Re-attach the namespaces an XHTML section declared to its prefixed
 * attributes.
 *
 * Sections reach the iframe through `srcdoc` so that browser extensions can
 * see them, and `srcdoc` is always parsed as HTML. An HTML parser has no
 * namespaces outside foreign content, so `epub:type="chapter"` lands in the
 * null namespace under the literal name `epub:type` and every CSS namespace
 * selector written against it matches nothing: the book's own
 * `div[epub|type="chapter"]` (which paints the illustration and the page
 * color of the IDPF media-query sample, #6038) as much as our
 * `aside[epub|type~="footnote"]`. The original attribute stays in place, and
 * the twin carries the same qualified name, so `getAttribute('epub:type')`
 * callers are unaffected either way.
 */
export const applyNamespacedAttributes = (document: Document) => {
  // `xmlns:` declarations survive HTML parsing as ordinary attributes, but only
  // as attributes: nothing scopes them any more, so a prefix has to be resolved
  // the way XML would resolve it, from the element's own ancestor chain. A flat
  // document-order map would carry a nested rebinding past the end of its
  // subtree and on to later siblings.
  const lookupNamespace = (element: Element, prefix: string) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const uri = node.getAttribute(`xmlns:${prefix}`);
      if (uri) return uri;
    }
    return null;
  };
  for (const element of document.querySelectorAll('*')) {
    // the names alone: most elements have no prefixed attribute, and an e-ink reader's DOM
    // (Readest Lite) builds each attribute of `attributes` with a native call
    for (const name of element.getAttributeNames()) {
      const [, prefix, localName] = PREFIXED_ATTR_REGEX.exec(name) ?? [];
      if (!prefix) continue;
      // Foliate can hand us a section fragment rather than the source XHTML
      // document, so the declaration on the original <html> may be gone.
      // `epub` has one fixed namespace in EPUB, which is enough to restore the
      // selectors used by the book's stylesheet (including noteref markers).
      // `xml` is bound by XML itself and is never declared, so `xml:lang`
      // needs the same treatment for a book's `[xml|lang="en"]` rule to match.
      const uri =
        prefix === 'xml'
          ? XML_NAMESPACE
          : (lookupNamespace(element, prefix) ?? (prefix === 'epub' ? EPUB_OPS_NAMESPACE : null));
      if (uri && !element.hasAttributeNS(uri, localName!)) {
        element.setAttributeNS(uri, name, element.getAttribute(name)!);
      }
    }
  }
};

/**
 * Marks the blockquotes that hold a section's own text, for Override Book
 * Layout: some converted books wrap every paragraph in one (#9812). They are of
 * a kind (class and style) that holds more than half of the section's text. An
 * indent that less text has, like a quotation's, means something and stays, and
 * so does one on a page of little text, like an epigraph's.
 */
export const applyMainTextMark = ({ body }: Document) => {
  const textLength = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').length ?? 0;
  const total = textLength(body);
  if (total < 500) return;
  const kinds = new Map<string, { quotes: Element[]; length: number }>();
  for (const quote of body.querySelectorAll('blockquote:not(blockquote blockquote)')) {
    const key = `${quote.getAttribute('class')}|${quote.getAttribute('style')}`;
    const kind = kinds.get(key) ?? { quotes: [], length: 0 };
    kind.quotes.push(quote);
    kind.length += textLength(quote);
    kinds.set(key, kind);
  }
  for (const { quotes, length } of kinds.values()) {
    if (length > total / 2) quotes.forEach((quote) => quote.classList.add('main-text'));
  }
};

/**
 * Mirror the top document's `data-eink` onto the book document so a user
 * stylesheet can branch on screen type (#5795). `userStylesheet` is in
 * SETTINGS_WHITELIST and syncs across devices, while `isEink` is per-device;
 * without this attribute an e-ink readability tweak (say a text stroke to
 * thicken a light CJK face) also lands on the user's phone and desktop.
 * Both values are written, matching useEinkMode, so `html[data-eink='false']`
 * can carry the LCD-only half of a rule.
 */
export const applyEinkModeAttribute = (document: Document, isEink: boolean) => {
  document.documentElement.setAttribute('data-eink', isEink ? 'true' : 'false');
};

// The reading area's size, for the vw/vh lengths transformStylesheet rewrites.
// In a vertical section a percentage padding resolves against the page height
// after the reader's top and bottom margins, which the paginator keeps in
// `--available-height`; vh follows it there, so a book that mixes the two
// keeps its proportions at every margin (#8734). The section's own direction
// decides: a vertical book can hold horizontal sections.
export const applyViewportUnits = (
  document: Document,
  width: number,
  height: number,
  vertical: boolean,
) => {
  // A section document can briefly have no root while the reader remounts.
  const root = document.documentElement as HTMLElement | null;
  if (!root || width <= 0 || height <= 0) return;
  root.style.setProperty('--readest-vw', `${width / 100}px`);
  root.style.setProperty(
    '--readest-vh',
    vertical ? `calc(var(--available-height, ${height}) * 0.01px)` : `${height / 100}px`,
  );
};

/**
 * Chromium resolves a percentage `top` or `bottom` on a relatively positioned
 * child of a table cell against the cell's height, even when the cell leaves
 * its height to the table. WebKit and Gecko leave the child in place there,
 * as the classic CSS vertical-centering recipe expects: the cell centers the
 * content, and `top: -50%` on the inner box is meant for Internet Explorer
 * alone. In Chromium the inner box moved up by half the page, and the
 * recipe's clipping box cut off the top of a chapter cover (#7953). Such an
 * inset is dropped here, as the other engines drop it.
 */
export const ignoreTableCellPercentInsets = (document: Document) => {
  const hasPercent = (value?: string) => !!value?.includes('%');
  // The book's own rules and inline styles with a percentage inset; the
  // computed values below decide which of them apply.
  const candidates = new Set<Element>();
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      const { selectorText, style, cssRules } = rule as CSSStyleRule;
      if (selectorText && (hasPercent(style.top) || hasPercent(style.bottom))) {
        try {
          for (const el of document.querySelectorAll(selectorText)) candidates.add(el);
        } catch {
          // A selector the DOM can't query, like a vendor pseudo-element, has no box here.
        }
      }
      if (cssRules) visit(cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visit(sheet.cssRules);
    } catch {
      // A cross-origin sheet's rules can't be read.
    }
  }
  for (const el of document.querySelectorAll<HTMLElement>('[style]')) {
    if (hasPercent(el.style.top) || hasPercent(el.style.bottom)) candidates.add(el);
  }
  // Read every element before writing any: a write invalidates style.
  const insets = Array.from(candidates).flatMap((el) => {
    // Gecko has no computedStyleMap, and needs no change.
    const style = el.computedStyleMap?.();
    const cell = el.parentElement?.computedStyleMap?.();
    if (
      style?.get('position')?.toString() !== 'relative' ||
      cell?.get('display')?.toString() !== 'table-cell' ||
      cell.get('height')?.toString() !== 'auto'
    )
      return [];
    return ['top', 'bottom']
      .filter((side) => hasPercent(style.get(side)?.toString()))
      .map((side) => ({ el: el as HTMLElement, side }));
  });
  for (const { el, side } of insets) el.style.setProperty(side, 'auto', 'important');
};

type MediaNode = { media?: MediaList; styleSheet?: CSSStyleSheet | null; cssRules?: CSSRuleList };
const authoredMedia = new WeakMap<MediaList, string>();

/**
 * Resolve the book's `@media (orientation: ...)` against the reading area.
 *
 * Inside a section the feature would describe the iframe, which the paginator
 * sizes to the column strip or the chapter height, so the query and the
 * content feed each other (#6038). Each feature in the parsed sheets is set to
 * an always/never condition instead, and re-resolved from the authored text
 * when the reading area turns. Only the media condition changes: selectors,
 * specificity and the rest of the query stay as the book wrote them.
 */
export const applyOrientationMedia = (document: Document, isLandscape: boolean) => {
  const visit = ({ media, styleSheet, cssRules }: MediaNode) => {
    const authored = media ? (authoredMedia.get(media) ?? media.mediaText) : '';
    if (media && /\(\s*orientation\s*:/i.test(authored)) {
      authoredMedia.set(media, authored);
      media.mediaText = authored.replace(
        /\(\s*orientation\s*:\s*(landscape|portrait)\s*\)/gi,
        (_, mode: string) =>
          (mode.toLowerCase() === 'landscape') === isLandscape
            ? '(min-width: 0px)'
            : '(min-width: 999999px)',
      );
    }
    if (styleSheet) visit(styleSheet);
    for (const rule of Array.from(cssRules ?? [])) visit(rule as MediaNode);
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visit(sheet);
    } catch {
      // A cross-origin sheet's rules can't be read; it keeps its own queries.
    }
  }
};

/**
  @param document should be the global `document`
*/
export const applyScrollbarStyle = (document: Document, hideScrollbar: boolean) => {
  const styleId = 'scrollbar-hide-style';
  let styleEl = document.getElementById(styleId) as HTMLStyleElement;

  if (hideScrollbar) {
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = 'foliate-view::part(container) { scrollbar-width: none; }';
  } else {
    if (styleEl) {
      styleEl.textContent = 'foliate-view::part(container) { scrollbar-width: thin; }';
    }
  }
};

const INLINE_IMAGE_CONTAINER_TAGS = new Set([
  'span',
  'rb',
  'ruby',
  'rt',
  'rp',
  'em',
  'strong',
  'b',
  'i',
  'u',
  's',
  'small',
  'sub',
  'sup',
  'mark',
  'cite',
  'q',
]);

// An element whose content flows on its parent's lines (a, span, a div made
// inline); anything else but an inline-block ends the line. An empty value
// is the initial `inline`, in environments that report unset props as ''.
const flowsInLine = (display: string) =>
  display === 'inline' || display === '' || display === 'contents' || display.startsWith('ruby');

// What comes first on the image's line, reading `node` in one direction:
// text, a line break (a <br> or a block), or neither
const scanLine = (node: Node, forward: boolean, win: Window): 'text' | 'break' | null => {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent?.trim() ? 'text' : null;
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as Element;
  const display = win.getComputedStyle(el).display;
  if (display === 'none') return null;
  if (el.localName === 'br') return 'break';
  if (display.startsWith('inline-')) return el.textContent?.trim() ? 'text' : null;
  if (!flowsInLine(display)) return 'break';
  const children = Array.from(el.childNodes);
  for (const child of forward ? children : children.reverse()) {
    const found = scanLine(child, forward, win);
    if (found) return found;
  }
  return null;
};

// Whether text shares the image's line: read out from the image and from each
// inline element around it (links included), up to a <br> or a block. A break
// ends the line in that direction for every element further out too.
const hasTextOnLine = (img: Element, win: Window): boolean => {
  const open = { backward: true, forward: true };
  for (let node: Element = img; node.parentElement; node = node.parentElement) {
    for (const forward of [false, true]) {
      const side = forward ? 'forward' : 'backward';
      let sib = open[side] ? (forward ? node.nextSibling : node.previousSibling) : null;
      for (; sib; sib = forward ? sib.nextSibling : sib.previousSibling) {
        const found = scanLine(sib, forward, win);
        if (found === 'text') return true;
        if (found === 'break') {
          open[side] = false;
          break;
        }
      }
    }
    if (!flowsInLine(win.getComputedStyle(node.parentElement).display)) return false;
  }
  return false;
};

// Text not shown, or taken out of the line, like a cover's label for screen
// readers (#9489)
const isOffLine = (el: Element, win: Window): boolean => {
  const { display, position } = win.getComputedStyle(el);
  return display === 'none' || position === 'absolute' || position === 'fixed';
};

const hasInlineTextSibling = (container: Element, targetNode: Node, win: Window): boolean => {
  const childNodes = Array.from(container.childNodes);
  const idx = childNodes.indexOf(targetNode as ChildNode);
  if (idx === -1) return false;

  for (const step of [-1, 1]) {
    for (let i = idx + step; i >= 0 && i < childNodes.length; i += step) {
      const node = childNodes[i]!;
      if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
        return true;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        const tag = el.tagName.toLowerCase();
        if (tag === 'br' || el.querySelector('br')) {
          break;
        }
        if (INLINE_IMAGE_CONTAINER_TAGS.has(tag) && el.textContent?.trim() && !isOffLine(el, win)) {
          return true;
        }
      }
    }
  }

  return false;
};

export const applyImageStyle = (document: Document, isDarkMode = false, isFixedLayout = false) => {
  const win = document.defaultView ?? window;
  // Two-phase (read then write): reading getComputedStyle after a class/style
  // write forces a style recalc, so gather every decision first and apply the
  // mutations afterwards (same reasoning as keepTextAlignment's split).
  const plans = Array.from(document.querySelectorAll('img')).map((img) => {
    const widthAttr = img.getAttribute('width');
    const percentWidth =
      widthAttr && (widthAttr.endsWith('%') || widthAttr.endsWith('vw'))
        ? parseFloat(widthAttr)
        : NaN;
    const heightAttr = img.getAttribute('height');
    const percentHeight =
      heightAttr && (heightAttr.endsWith('%') || heightAttr.endsWith('vh'))
        ? parseFloat(heightAttr)
        : NaN;
    const noEnlarge = img.getAttribute('zy-enlarge-src') === 'none';
    const paragraph = img.closest('p');
    let leadingImageParagraph: HTMLParagraphElement | null = null;
    if (paragraph) {
      const before = document.createRange();
      before.setStart(paragraph, 0);
      before.setEndBefore(img);
      if (!before.toString().trim()) leadingImageParagraph = paragraph;
    }

    let inlineWithText = false;
    let keepBaseline = false;
    let besideBareText = false;
    const isGaiji = !!(img.className && /(?:^|\s)gaiji(?:-|\s|$)/i.test(img.className));
    const parent = img.parentNode;
    if (parent && parent.nodeType === Node.ELEMENT_NODE) {
      let hasTextSiblings = false;
      let targetNode: Node = img;
      let container: Element | null = parent as Element;

      while (container) {
        if (hasInlineTextSibling(container, targetNode, win)) {
          hasTextSiblings = true;
          break;
        }
        const hasBrInWrapper = Array.from(container.childNodes).some(
          (node) =>
            node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName.toUpperCase() === 'BR',
        );
        if (hasBrInWrapper) break;

        const parentElem: Element | null = container.parentElement;
        if (parentElem && INLINE_IMAGE_CONTAINER_TAGS.has(container.tagName.toLowerCase())) {
          targetNode = container;
          container = parentElem;
        } else {
          break;
        }
      }
      // A glyph image standing in for a character is never sized as a share
      // of the line; a title image the book sizes that way keeps it (#7039).
      // computedStyleMap keeps the percentage that getComputedStyle resolves,
      // also inside a calc() (serialized as e.g. `calc(30% - 1px)`).
      const width = img.computedStyleMap?.().get('width');
      const percentSized = !!width && width.toString().includes('%');
      // A picture the book makes a block or floats is never on the line of
      // the text beside it in the markup (#8807).
      const style = win.getComputedStyle(img);
      const float = style.getPropertyValue('float');
      const onTextLine =
        (style.display === '' || style.display.startsWith('inline')) &&
        (float === '' || float === 'none');
      inlineWithText = ((hasTextSiblings && onTextLine) || isGaiji) && !percentSized;
      if (inlineWithText) {
        // Only supply Readest's baseline default when the book leaves
        // vertical-align at its initial value; an author-set value (e.g. a CJK
        // glyph-substitution image nudged with `vertical-align: -0.15em`) must
        // win. Empty string covers environments that report unset props as ''.
        const valign = style.verticalAlign;
        keepBaseline = valign === '' || valign === 'baseline';
        // The div block rule keeps to what has-text-siblings meant before #7437
        // widened it: a text node in the parent and no <br>.
        const nodes = Array.from(parent.childNodes);
        besideBareText =
          nodes.some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) &&
          !nodes.some((node) => node.nodeName.toUpperCase() === 'BR');
      }
    }
    return {
      img,
      percentWidth,
      percentHeight,
      inlineWithText,
      keepBaseline,
      besideBareText,
      noEnlarge,
      leadingImageParagraph,
      aloneOnLine: !hasTextOnLine(img, win),
    };
  });

  const rootStyle = document.documentElement?.style;
  const availableHeight = rootStyle
    ? parseFloat(rootStyle.getPropertyValue('--available-height'))
    : NaN;
  const baseHeight =
    !isNaN(availableHeight) && availableHeight > 0
      ? availableHeight
      : (win?.innerHeight ?? window.innerHeight);

  const availableWidth = rootStyle
    ? parseFloat(rootStyle.getPropertyValue('--available-width'))
    : NaN;
  const baseWidth =
    !isNaN(availableWidth) && availableWidth > 0
      ? availableWidth
      : (win?.innerWidth ?? window.innerWidth);

  for (const {
    img,
    percentWidth,
    percentHeight,
    inlineWithText,
    keepBaseline,
    besideBareText,
    noEnlarge,
    leadingImageParagraph,
    aloneOnLine,
  } of plans) {
    leadingImageParagraph?.classList.add('leading-image');
    if (aloneOnLine) img.classList.add('alone-on-line');
    if (!isNaN(percentWidth)) {
      img.style.width = `${(percentWidth / 100) * baseWidth}px`;
      img.removeAttribute('width');
    }
    if (!isNaN(percentHeight)) {
      img.style.height = `${(percentHeight / 100) * baseHeight}px`;
      img.removeAttribute('height');
    }
    if (!isNaN(percentWidth) && !isNaN(percentHeight)) {
      img.style.objectFit = 'contain';
    }
    if (inlineWithText) {
      img.classList.add('has-text-siblings');
      if (keepBaseline) img.classList.add('has-text-siblings-baseline');
      if (besideBareText) img.classList.add('beside-bare-text');
    }
    if (noEnlarge) {
      img.style.setProperty('pointer-events', 'none');
    }
  }
  document.querySelectorAll('hr').forEach((hr) => {
    const computedStyle = window.getComputedStyle(hr);
    if (computedStyle.backgroundImage && computedStyle.backgroundImage !== 'none') {
      hr.classList.add('background-img');
    }
  });
  classifyAndTagStandaloneDiagrams(document, isDarkMode, isFixedLayout);
  // A section holding only one image, with no text, is a picture page.
  // An svg's title and desc are never drawn.
  const images = document.body?.querySelectorAll('img, svg');
  if (images?.length === 1) {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let hasText = false;
    for (let node = texts.nextNode(); node && !hasText; node = texts.nextNode()) {
      hasText =
        !!node.textContent?.trim() &&
        !node.parentElement?.closest('title, desc, metadata, style, script');
    }
    if (!hasText) images[0]!.classList.add('lone-image');
  }
  // A picture page can wrap its image in an svg with preserveAspectRatio="none":
  // calibre's cover page (a 100%-wide svg whose height the page caps) or a
  // Duokan full-bleed page (an svg as large as the page tile). "none" stretches
  // the picture to that box (#8689), so an svg that only wraps a picture draws
  // it at the picture's own shape. An svg beside text keeps the book's value.
  const svg = document.body?.querySelector('svg.lone-image[preserveAspectRatio^="none"]');
  if (!svg || isFixedLayout) return;
  const drawn = Array.from(svg.children).filter(
    (el) => !['title', 'desc', 'metadata'].includes(el.localName),
  );
  if (drawn.length === 1 && drawn[0]!.localName === 'image') {
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  }
};

// The enlarged link hit area positions every link and its ::before box, and
// paginated layout slows down with each positioned box: a Strong's dictionary
// section went from 1.3s to 10s to lay out, and a 20 MB concordance with 273k
// links never finished. Opt a document in only when it has few enough links.
export const applyLinkHitArea = (document: Document) => {
  if (document.links.length <= MAX_ENLARGED_LINKS) {
    document.documentElement.classList.add(LINK_HIT_AREA_CLASS);
  }
};

export const keepTextAlignment = (document: Document) => {
  // Why two-phase: the previous version read getComputedStyle and wrote
  // classList.add inside the same forEach pass. classList.add invalidates
  // the document's style cache (CSS selectors may target the class on
  // descendants), so the next getComputedStyle() in the loop forced the
  // browser to recompute style for the whole document. With ~hundreds of
  // p/div/blockquote/dd elements per chapter (a typical Harry Potter
  // section) that turned the loop into N x layout — visible on a release
  // Android build as a 1210ms "Forced reflow" violation in the browser
  // console and the dominant chunk of "Layout = 32.8% of TBT" in the
  // open-book Performance trace.
  //
  // Two-phase read-then-write keeps the loop O(N) elements + 1 recalc
  // instead of O(N) recalcs.
  const win = document.defaultView ?? window;
  // A chunk of a huge section (foliate-js section-chunks.js) holds a hidden
  // placeholder for every element outside it; never read those.
  const els = document.querySelectorAll(':is(div, p, blockquote, dd):not([data-foliate-chunk])');
  const alignClasses = new Array<string | null>(els.length);
  // Read pass: collect computed text-align for every element. The browser
  // computes style once for the whole document on the first call, then
  // every subsequent getComputedStyle in this pass reuses that result.
  for (let i = 0; i < els.length; i++) {
    // by its CSS name: an e-ink reader's DOM (Readest Lite) converts a camelCase one each read
    const align = win.getComputedStyle(els[i]!).getPropertyValue('text-align');
    if (align === 'center') alignClasses[i] = 'aligned-center';
    else if (align === 'left') alignClasses[i] = 'aligned-left';
    else if (align === 'right') alignClasses[i] = 'aligned-right';
    else if (align === 'justify') alignClasses[i] = 'aligned-justify';
    else alignClasses[i] = null;
  }
  // Write pass: applies all classList changes in a single batch. Style
  // invalidation happens once at the end, when the next layout-affecting
  // operation forces a flush.
  for (let i = 0; i < els.length; i++) {
    const cls = alignClasses[i];
    if (cls) els[i]!.classList.add(cls);
  }
};

/**
 * Blend mode for the annotation overlay (`--overlayer-highlight-blend-mode`).
 *
 * The overlay is an SVG sibling of the content iframe, so it blends against
 * whatever the page paints behind it — the mode has to follow the *page*
 * background, not the app theme. `screen` lightens a dark page, but over a
 * white one it is a no-op on the background and only tints the glyphs, which is
 * how highlights went missing on PDFs in dark mode (#5790, #5930, #5943). A
 * pre-paginated page keeps the book's own bitmap unless the reader asked us to
 * invert it or to re-render it in the theme colors, so a dark theme alone says
 * nothing about how dark the page is.
 *
 * WebKit drops the blend, and draws the bare fill, once anything in the chapter
 * gets a compositing layer: a table that scrolls is enough. A translucent fill
 * still reads as a tint then, but the opaque mask `difference` needs on B&W
 * e-ink covers the text, so WebKit gets a translucent gray there instead (see
 * getOverlayerOpacity and getAnnotationOverlayColor).
 */
export const getOverlayerBlendMode = ({
  isDarkMode,
  isBwEink,
  isFixedLayout = false,
  invertImgColorInDark = false,
  applyThemeToPDF = false,
  format,
}: {
  isDarkMode: boolean;
  isBwEink: boolean;
  isFixedLayout?: boolean;
  invertImgColorInDark?: boolean;
  applyThemeToPDF?: boolean;
  format?: BookFormat;
}): 'difference' | 'screen' | 'multiply' | 'normal' => {
  if (isBwEink) return isWebKitEngine() ? 'normal' : 'difference';
  if (!isDarkMode) return 'multiply';
  const isDarkPage =
    !isFixedLayout || invertImgColorInDark || (format === 'PDF' && applyThemeToPDF);
  return isDarkPage ? 'screen' : 'multiply';
};

/** Opacity for the annotation overlay (`--overlayer-highlight-opacity`). */
export const getOverlayerOpacity = ({
  isBwEink,
  highlightOpacity,
}: {
  isBwEink: boolean;
  highlightOpacity: number;
}): number => {
  if (!isBwEink) return highlightOpacity;
  return isWebKitEngine() ? 0.4 : 1;
};

/**
 * The colors the PDF renderer recolors pages to, or undefined to leave pages as
 * the book has them. Embedded photos keep their own colors unless images are to
 * be inverted in dark mode too (#6548).
 */
export const getPDFPageColors = (viewSettings: ViewSettings, themeCode: ThemeCode) =>
  viewSettings.applyThemeToPDF
    ? {
        background: themeCode.bg,
        foreground: themeCode.fg,
        keepImages: !(themeCode.isDarkMode && viewSettings.invertImgColorInDark),
      }
    : undefined;

export const applyFixedlayoutStyles = (
  document: Document,
  viewSettings: ViewSettings,
  themeCode?: ThemeCode,
  format?: BookFormat,
) => {
  if (!themeCode) {
    themeCode = getThemeCode();
  }
  const { bg, fg, primary, isDarkMode } = themeCode;
  // PDF and comic pages are rendered by the app, so they take the theme colors.
  // Fixed-layout EPUB pages are authored by the book: theming the page repaints
  // the background the book drew and, because a dark color scheme also swaps the
  // browser default text color, recolors text the book never colored (#5649).
  const appRendered = !format || FIXED_LAYOUT_FORMATS.has(format);
  const isEink = viewSettings.isEink;
  const overrideColor = viewSettings.overrideColor!;
  const invertImgColorInDark = viewSettings.invertImgColorInDark!;
  const contrast = viewSettings.contrast ?? 100;
  const imgFilters: string[] = [];
  // The renderer already recolors a themed PDF page, images included when they
  // are to be inverted; inverting or blending it again would darken or flip the
  // theme colors (#6548).
  const isThemedPDF = format === 'PDF' && viewSettings.applyThemeToPDF;
  const transparentImages = !!viewSettings.transparentImageBackground && format !== 'PDF';
  if (transparentImages) imgFilters.push(WHITE_TRANSPARENCY_FILTER);
  // hue-rotate flips the hues back, so a blue link stays blue
  if (isDarkMode && invertImgColorInDark && !isThemedPDF) {
    imgFilters.push('invert(100%) hue-rotate(180deg)');
    if (format === 'PDF') {
      mountInvertedTextLiftFilter(document);
      imgFilters.push(INVERTED_TEXT_LIFT_FILTER);
    }
  }
  if (contrast !== 100) imgFilters.push(`contrast(${contrast}%)`);
  const imgFilter = imgFilters.length ? `filter: ${imgFilters.join(' ')};` : '';
  const darkMixBlendMode = bg === '#000000' ? 'luminosity' : 'overlay';
  // A PDF page can stay white in a dark theme
  const isDarkPage =
    isDarkMode &&
    (isThemedPDF || invertImgColorInDark || (overrideColor && darkMixBlendMode === 'overlay'));
  const selectionColor = isEink
    ? `rgb(${isDarkPage ? '255 255 255' : '0 0 0'} / .25)`
    : `rgb(22 131 216 / ${isDarkPage ? 0.4 : 0.14})`;
  const existingStyleId = 'fixed-layout-styles';
  let style = document.getElementById(existingStyleId) as HTMLStyleElement;
  if (style) {
    style.remove();
  }
  style = document.createElement('style');
  style.id = existingStyleId;
  style.textContent = `
    html {
      --theme-bg-color: ${bg};
      --theme-fg-color: ${fg};
      --theme-primary-color: ${primary};
      color-scheme: ${appRendered && isDarkMode ? 'dark' : 'light'};
      /* Chrome for Android's text autosizing rescales line metrics and shifts
         absolutely positioned per-letter text in fixed-layout books (#5641). */
      -webkit-text-size-adjust: none;
      text-size-adjust: none;
    }
    body {
      position: relative;
      ${appRendered ? 'background-color: var(--theme-bg-color);' : ''}
    }
    ${isEink ? getEinkSelectionStyles() : ''}
    ${
      format === 'PDF'
        ? `/* PDF.js sizes the layers in unrotated coordinates. Match the canvas viewport. */
    :is(.textLayer, .annotationLayer)[data-main-rotation="90"] {
      transform: rotate(90deg) translateY(-100%);
    }
    :is(.textLayer, .annotationLayer)[data-main-rotation="180"] {
      transform: rotate(180deg) translate(-100%, -100%);
    }
    :is(.textLayer, .annotationLayer)[data-main-rotation="270"] {
      transform: rotate(270deg) translateX(-100%);
    }
    /* Drawn as one shape instead, see pdfSelection.ts */
    .textLayer ::selection {
      color: transparent;
      background: transparent;
    }
    .pdf-selection {
      position: absolute;
      /* It has no content to size it when a page is cropped like its layers */
      inset: 0 !important;
      pointer-events: none;
      background: ${selectionColor};
      ${isDarkPage || isThemedPDF ? '' : 'mix-blend-mode: multiply;'}
    }`
        : ''
    }
    #canvas {
      display: inline-block;
      width: fit-content;
      height: fit-content;
      background-color: var(--theme-bg-color);
    }
    img, canvas {
      ${imgFilter}
      ${!transparentImages && overrideColor && !isThemedPDF ? `mix-blend-mode: ${isDarkMode ? darkMixBlendMode : 'multiply'};` : ''}
    }
    ${
      transparentImages
        ? `svg image { ${imgFilter} }
    img, svg image { mix-blend-mode: normal !important; background-color: transparent !important; }`
        : ''
    }
    img.singlePage {
      position: relative;
    }
    /* An unsized <image> draws at its natural size, which is the page size,
       but a percentage-height svg in an auto-height block is only 150px tall
       and would clip it to a strip (#6530). */
    svg:not([viewBox]):has(> image:not([width])) {
      overflow: visible;
    }
  `;
  document.head.appendChild(style);
};
