import environmentConfig, { isTauriAppPlatform } from '@/services/environment';
import { CJK_SANS_SERIF_FONTS, FALLBACK_FONTS } from '@/services/constants';
import { getRuntimeConfig } from '@/services/runtimeConfig';
import { ViewSettings } from '@/types/book';
import { isCJKEnv } from '@/utils/misc';
import { getFilename } from '@/utils/path';
import { md5Fingerprint } from '@/utils/md5';

export type FontFormat = 'ttf' | 'otf' | 'woff' | 'woff2';

const basicGoogleFonts = [
  { family: 'Bitter', weights: 'ital,wght@0,100..900;1,100..900' },
  { family: 'Fira Code', weights: 'wght@300..700' },
  { family: 'Literata', weights: 'ital,opsz,wght@0,7..72,200..900;1,7..72,200..900' },
  { family: 'Merriweather', weights: 'ital,opsz,wght@0,18..144,300..900;1,18..144,300..900' },
  { family: 'Noto Sans', weights: 'ital,wght@0,100..900;1,100..900' },
  { family: 'Open Sans', weights: 'ital,wght@0,300..800;1,300..800' },
  { family: 'Roboto', weights: 'ital,wght@0,100..900;1,100..900' },
  { family: 'Roboto Slab', weights: 'ital,wght@0,100..900;1,100..900' },
  { family: 'Vollkorn', weights: 'ital,wght@0,400..900;1,400..900' },
  { family: 'PT Sans', weights: 'ital,wght@0,400;0,700;1,400;1,700' },
  { family: 'PT Serif', weights: 'ital,wght@0,400;0,700;1,400;1,700' },
  { family: 'PT Mono', weights: '' },
];

const cjkGoogleFonts = ['LXGW WenKai TC', 'Noto Sans SC', 'Noto Sans TC', 'Noto Serif JP'];

const getBasicFontUrl = () =>
  `https://fonts.googleapis.com/css2?${basicGoogleFonts
    .map(
      ({ family, weights }) =>
        `family=${encodeURIComponent(family)}${weights ? `:${weights}` : ''}`,
    )
    .join('&')}&display=swap`;

// CJK bundles Readest serves itself. The default CDN only answers CORS for
// readest.com origins, so a self-hosted deployment on a custom domain gets each
// of these blocked unless it points FONT_BASE_URL at a host it controls (#5550).
const hostedCJKFonts = [
  'Huiwen-MinchoGBK',
  'KingHwa_OldSong',
  'Source Han Serif CN',
  'GuanKiapTsingKhai-T',
];

const DEFAULT_FONT_BASE_URL = 'https://storage.readest.com/public/font/dist';

const getFontBaseUrl = () =>
  (getRuntimeConfig()?.fontBaseUrl || DEFAULT_FONT_BASE_URL).replace(/\/+$/, '');

// The default CJK font. It has every common character.
const COMPLETE_CJK_FONT = 'LXGW WenKai GB Screen';

const getCJKFontUrls = (): Record<string, string> => {
  const fontBaseUrl = getFontBaseUrl();
  return {
    'MiSans L3':
      'https://cdn.jsdelivr.net/npm/misans-webfont@1.0.4/misans-l3/misans-l3/result.min.css',
    [COMPLETE_CJK_FONT]:
      'https://cdnjs.cloudflare.com/ajax/libs/lxgw-wenkai-screen-web/1.520.0/lxgwwenkaigbscreen/result.css',
    ...Object.fromEntries(
      hostedCJKFonts.map((family) => [
        family,
        `${fontBaseUrl}/${encodeURIComponent(family)}/result.css`,
      ]),
    ),
    ...Object.fromEntries(
      cjkGoogleFonts.map((family) => [
        family,
        `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}&display=swap`,
      ]),
    ),
  };
};

type FontSettings = Pick<
  ViewSettings,
  | 'serifFont'
  | 'sansSerifFont'
  | 'defaultCJKFont'
  | 'fallbackFonts'
  | 'userStylesheet'
  | 'userUIStylesheet'
>;

/** The CSS and attributes of a chapter that can name a font. */
export const getNamedFonts = (document: Document) => {
  const names = Array.from(
    document.querySelectorAll('[style*="font" i], [style*="--"], [face], [font-family]'),
    (element) => ['style', 'face', 'font-family'].map((name) => element.getAttribute(name)).join(),
  );
  const readSheet = (sheet: CSSStyleSheet | CSSGroupingRule) => {
    try {
      for (const rule of Array.from(sheet.cssRules) as (CSSStyleRule & CSSImportRule)[]) {
        // All of a rule: the name can be in a variable. But the reader's own rule for
        // them (getFontStyles) lists every font there is, used or not.
        const isReaders = rule.style?.getPropertyValue('--min-font-size');
        if (rule.selectorText && !isReaders) names.push(rule.style.cssText);
        if (rule.cssRules) readSheet(rule);
        if (rule.styleSheet) readSheet(rule.styleSheet);
      }
    } catch {
      // A stylesheet from another site can't be read.
    }
  };
  Array.from(document.styleSheets).forEach(readSheet);
  return names.join();
};

// Each CJK family is 100 to 600 @font-face rules, and a document is slower to
// lay out with every one of them (#9714). It gets the families that can draw
// its text: the selected ones, the next in the list for what those lack, and
// the ones that the book or the reader's own CSS names.
const isCJKFontUsed = (document: Document, fonts: FontSettings) => {
  const { serifFont, sansSerifFont, defaultCJKFont, fallbackFonts = [] } = fonts;
  const used = [serifFont, sansSerifFont, defaultCJKFont, ...fallbackFonts, ...FALLBACK_FONTS];
  if (defaultCJKFont !== COMPLETE_CJK_FONT) used.push(COMPLETE_CJK_FONT, ...CJK_SANS_SERIF_FONTS);
  const named = [getNamedFonts(document), fonts.userStylesheet, fonts.userUIStylesheet]
    .join()
    .toLowerCase();
  // Any family in the list can be the one with a character this rare.
  const hasRareCharacters = /[\u{20000}-\u{3FFFF}]/u.test(document.body?.textContent ?? '');
  return (family: string) =>
    hasRareCharacters || used.includes(family) || named.includes(family.toLowerCase());
};

const CJK_FONT_FACES_ID = 'cjk-font-faces';

const getAdditionalCJKFontFaces = () => `
  @font-face {
    font-family: "FangSong";
    font-display: swap;
    src: local("Fang Song"), local("FangSong"), local("Noto Serif CJK"), local("Source Han Serif SC VF"), url("https://db.onlinewebfonts.com/t/2ecbfe1d9bfc191c6f15c0ccc23cbd43.eot");
    src: url("https://db.onlinewebfonts.com/t/2ecbfe1d9bfc191c6f15c0ccc23cbd43.eot?#iefix") format("embedded-opentype"),
    url("https://db.onlinewebfonts.com/t/2ecbfe1d9bfc191c6f15c0ccc23cbd43.woff2") format("woff2"),
    url("https://db.onlinewebfonts.com/t/2ecbfe1d9bfc191c6f15c0ccc23cbd43.woff") format("woff"),
    url("https://db.onlinewebfonts.com/t/2ecbfe1d9bfc191c6f15c0ccc23cbd43.ttf") format("truetype"),
    url("https://db.onlinewebfonts.com/t/2ecbfe1d9bfc191c6f15c0ccc23cbd43.svg#FangSong") format("svg");
  }
  @font-face {
    font-family: "Kaiti";
    font-display: swap;
    src: local("Kai"), local("KaiTi"), local("AR PL UKai"), local("LXGW WenKai GB Screen"), url("https://db.onlinewebfonts.com/t/1ee9941f1b8c128110ca4307dda59917.eot");
    src: url("https://db.onlinewebfonts.com/t/1ee9941f1b8c128110ca4307dda59917.eot?#iefix")format("embedded-opentype"),
    url("https://db.onlinewebfonts.com/t/1ee9941f1b8c128110ca4307dda59917.woff2")format("woff2"),
    url("https://db.onlinewebfonts.com/t/1ee9941f1b8c128110ca4307dda59917.woff")format("woff"),
    url("https://db.onlinewebfonts.com/t/1ee9941f1b8c128110ca4307dda59917.ttf")format("truetype"),
    url("https://db.onlinewebfonts.com/t/1ee9941f1b8c128110ca4307dda59917.svg#STKaiti")format("svg");
  }
  @font-face {
    font-family: "Heiti";
    font-display: swap;
    src: local("Hei"), local("SimHei"), local("WenQuanYi Zen Hei"), local("Source Han Sans SC VF"), url("https://db.onlinewebfonts.com/t/a4948b9d43a91468825a5251df1ec58d.eot");
    src: url("https://db.onlinewebfonts.com/t/a4948b9d43a91468825a5251df1ec58d.eot?#iefix")format("embedded-opentype"),
    url("https://db.onlinewebfonts.com/t/a4948b9d43a91468825a5251df1ec58d.woff2")format("woff2"),
    url("https://db.onlinewebfonts.com/t/a4948b9d43a91468825a5251df1ec58d.woff")format("woff"),
    url("https://db.onlinewebfonts.com/t/a4948b9d43a91468825a5251df1ec58d.ttf")format("truetype"),
    url("https://db.onlinewebfonts.com/t/a4948b9d43a91468825a5251df1ec58d.svg#WenQuanYi Micro Hei")format("svg");
  }
  @font-face {
    font-family: "XiHeiti";
    font-display: swap;
    src: local("PingFang SC"), local("Microsoft YaHei"), local("WenQuanYi Micro Hei"), local("FZHei-B01"), url("https://db.onlinewebfonts.com/t/4f0b783ba4a1b381fc7e7af81ecab481.eot");
    src: url("https://db.onlinewebfonts.com/t/4f0b783ba4a1b381fc7e7af81ecab481.eot?#iefix")format("embedded-opentype"),
    url("https://db.onlinewebfonts.com/t/4f0b783ba4a1b381fc7e7af81ecab481.woff2")format("woff2"),
    url("https://db.onlinewebfonts.com/t/4f0b783ba4a1b381fc7e7af81ecab481.woff")format("woff"),
    url("https://db.onlinewebfonts.com/t/4f0b783ba4a1b381fc7e7af81ecab481.ttf")format("truetype"),
    url("https://db.onlinewebfonts.com/t/4f0b783ba4a1b381fc7e7af81ecab481.svg#STHeiti J Light")format("svg");
}
`;

// The WebView caches a Google Fonts stylesheet for a day and serves it stale
// for a week more, but the font files it lists for a year. Offline after that
// week a new section's stylesheet fails and its text falls back to the system
// font (#7580), so the apps keep the last loaded copy in the cache dir and
// mount it when the link fails. On the web the service worker caches it.
const googleFontsCssPath = (href: string) => `google-fonts/${md5Fingerprint(href)}.css`;
const keptFontCss = new Set<string>();

const keepGoogleFontsCssOffline = (document: Document, link: HTMLLinkElement) => {
  if (!isTauriAppPlatform() || !link.href.startsWith('https://fonts.googleapis.com/')) return;
  link.addEventListener('load', async () => {
    if (keptFontCss.has(link.href)) return;
    try {
      const css = Array.from(link.sheet?.cssRules ?? [], (rule) => rule.cssText).join('\n');
      if (!css) return;
      keptFontCss.add(link.href);
      const appService = await environmentConfig.getAppService();
      await appService.writeFile(googleFontsCssPath(link.href), 'Cache', css);
    } catch {
      // Unreadable sheet or failed write: keep whatever copy is there, and
      // let a later load of this stylesheet try again.
      keptFontCss.delete(link.href);
    }
  });
  link.addEventListener('error', async () => {
    try {
      const appService = await environmentConfig.getAppService();
      const css = await appService.readFile(googleFontsCssPath(link.href), 'Cache', 'text');
      if (typeof css !== 'string' || !css) return;
      const style = document.createElement('style');
      style.textContent = css;
      link.after(style);
    } catch {
      // No copy kept yet.
    }
  });
};

/**
 * Mount the bundled fonts that are not in the document yet. With `fonts`, only
 * the CJK families the document uses are mounted, otherwise all of them.
 */
export const mountAdditionalFonts = async (
  document: Document,
  isCJK = false,
  fonts?: FontSettings,
) => {
  // An SVG spine item has no <head> to mount into.
  if (!document.head) return;

  const mountStylesheet = (href: string, onError?: () => void) => {
    const links = Array.from(document.head.querySelectorAll('link'));
    if (links.some((link) => link.getAttribute('href') === href && !link.dataset['failed'])) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.crossOrigin = 'anonymous';
    link.addEventListener('error', () => {
      onError?.();
      // The next mount tries it again.
      link.dataset['failed'] = 'true';
    });
    keepGoogleFontsCssOffline(document, link);
    document.head.appendChild(link);
  };

  mountStylesheet(getBasicFontUrl());
  if (!isCJK && !isCJKEnv()) return;

  if (!document.getElementById(CJK_FONT_FACES_ID)) {
    const style = document.createElement('style');
    style.id = CJK_FONT_FACES_ID;
    style.textContent = getAdditionalCJKFontFaces();
    document.head.appendChild(style);
  }
  const isUsed = fonts ? isCJKFontUsed(document, fonts) : () => true;
  // The other families are on other hosts, so they stand in for a blocked one.
  const mountAll = fonts && (() => mountAdditionalFonts(document, isCJK));
  for (const [family, url] of Object.entries(getCJKFontUrls())) {
    if (isUsed(family)) mountStylesheet(url, mountAll);
  }
};

export type FontStyle = 'normal' | 'italic' | 'oblique';

export interface CustomFont {
  id: string;
  name: string;
  path: string;
  family?: string;
  style?: string;
  weight?: number;
  variable?: boolean;

  /**
   * Cross-device content hash. Set on imports new enough to participate
   * in replica sync (`partialMD5 + byteSize + filename`). Legacy fonts
   * (created before replica sync) leave this undefined and never publish
   * — re-import to enable cloud sync.
   */
  contentId?: string;
  /**
   * Per-font directory name relative to the `Fonts` base. New imports
   * land at `<bundleDir>/<filename>`; legacy imports keep their flat
   * `<filename>` path with bundleDir undefined.
   */
  bundleDir?: string;
  /** File size in bytes — used by the replica manifest, optional for legacy. */
  byteSize?: number;
  /**
   * On a remote-pulled placeholder, set to true until the binary download
   * lands. The transfer-complete handler clears it via the font store's
   * markAvailable hook.
   */
  unavailable?: boolean;
  /**
   * Reincarnation token — opaque value that revives a tombstoned remote
   * row. Mirrors the dictionary mechanism.
   */
  reincarnation?: string;

  downloadedAt?: number;
  deletedAt?: number;

  blobUrl?: string;
  loaded?: boolean;
  error?: string;
}

export type CustomFontInfo = Partial<CustomFont> &
  Required<Pick<CustomFont, 'path' | 'name' | 'family' | 'style' | 'weight' | 'variable'>>;

export function getFontName(path: string): string {
  const fileName = getFilename(path);
  return fileName.replace(/\.(ttf|otf|woff|woff2)$/i, '');
}

export function getFontId(name: string): string {
  return md5Fingerprint(name);
}

export function getFontFormat(path: string): FontFormat {
  const extension = path.toLowerCase().split('.').pop();
  switch (extension) {
    case 'ttf':
      return 'ttf';
    case 'otf':
      return 'otf';
    case 'woff':
      return 'woff';
    case 'woff2':
      return 'woff2';
    default:
      return 'ttf';
  }
}

export function getMimeType(format: FontFormat): string {
  const types = { ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2' };
  return types[format] || 'font/ttf';
}

export function getCSSFormatString(format: FontFormat): string {
  const formats = { ttf: 'truetype', otf: 'opentype', woff: 'woff', woff2: 'woff2' };
  return formats[format] || 'truetype';
}

export function createFontFamily(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}

export function createFontCSS(font: CustomFont): string {
  const format = getFontFormat(font.path);
  const cssFormat = getCSSFormatString(format);
  const fontFamily = createFontFamily(font.family || font.name);
  const fontStyle = font.style || 'normal';
  const fontWeight = font.weight || 400;
  const variable = font.variable || false;
  // A variable font leaves its weight to the font's own axis range. Its style
  // is still named when it is not upright: an italic variable file imported
  // next to the roman one of the same family is otherwise a second upright
  // face, and whichever mounts last renders both styles (#8851).
  if (!font.blobUrl) {
    throw new Error(`Blob URL not available for font: ${font.name}`);
  }

  const css = `
    @font-face {
      font-family: "${fontFamily}";
      ${variable && fontStyle === 'normal' ? '' : `font-style: ${fontStyle};`}
      ${variable ? '' : `font-weight: ${fontWeight};`}
      src: url("${font.blobUrl}") format("${cssFormat}");
      font-display: swap;
    }
  `;

  return css;
}

export function createCustomFont(
  path: string,
  options?: Partial<Omit<CustomFont, 'id' | 'path'>>,
): CustomFont {
  const name = options?.name || getFontName(path);
  // Spread options first so replica-sync fields (contentId, bundleDir,
  // byteSize) flow through from the import path. The earlier hand-
  // picked field list silently dropped them, leaving font.contentId
  // undefined → publishFontUpsert short-circuited on `!contentId` →
  // newly imported fonts never published their replica row.
  return {
    ...options,
    id: getFontId(name),
    name,
    path,
  };
}

/** Mounts `fonts` in a document in place of the ones it has. */
export const mountCustomFonts = (document: Document, fonts: CustomFont[]) => {
  const ids = fonts.map((font) => `custom-font-${font.id}`);
  document.querySelectorAll('style[id^="custom-font-"]').forEach((style) => {
    if (!ids.includes(style.id)) style.remove();
  });
  fonts.forEach((font) => mountCustomFont(document, font));
};

export const mountCustomFont = (document: Document, font: CustomFont) => {
  // An SVG spine item has no <head> to mount into.
  if (!document.head) return;
  const fontStyleId = `custom-font-${font.id}`;
  const styleElement = document.getElementById(fontStyleId) || document.createElement('style');
  styleElement.id = fontStyleId;
  const css = createFontCSS(font);
  // Setting the same rule again reloads the font, which WebKit refuses for the
  // URL of a file.
  if (styleElement.textContent !== css) styleElement.textContent = css;

  if (!styleElement.parentNode) {
    document.head.appendChild(styleElement);
  }
};
