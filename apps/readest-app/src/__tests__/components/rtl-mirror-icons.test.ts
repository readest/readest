// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * Back/forward arrows and chevrons point the way the UI reads, so in an RTL UI
 * they mirror. There is one way to do it (DESIGN.md §2.8): `rtl:-scale-x-100`
 * on the icon. A mirror never turns a glyph upside down, which
 * `rtl:rotate-180` does, and an `isRtl ? <Forward/> : <Back/>` swap is read
 * once at mount and drifts from the `dir` the page actually has.
 */

const SRC = resolve(process.cwd(), 'src');
const MIRROR = 'rtl:-scale-x-100';

const ICON_NAME =
  '(?:Md|Io|IoMd|Fi|Lu|Pi|Hi|Bi|Ri|Tb|Fa)\\w*?(?:ArrowBack(?:IosNew|Ios)?|ArrowForward(?:Ios)?|Chevron(?:Left|Right|Back|Forward))';
const ICON_TAG = new RegExp(`<(${ICON_NAME})(?![\\w.])`, 'g');
const ICON_START = new RegExp(`^\\s*[(\\s]*<?\\s*${ICON_NAME}\\b`);

const CLOSE: Record<string, string> = { '{': '}', '(': ')', '[': ']' };

/**
 * Reads from `from` to the first character in `stops` that sits outside any
 * string or bracket, so an `=>` or a `>` inside `{...}` doesn't end a JSX tag.
 * Returns the index of that character (or of the closing bracket of an
 * enclosing group, or the end of the text).
 */
const scanTo = (src: string, from: number, stops: string): number => {
  const open: string[] = [];
  for (let i = from; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === "'" || ch === '"' || ch === '`') {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
    } else if (ch in CLOSE) {
      open.push(CLOSE[ch]!);
    } else if (open.length && ch === open[open.length - 1]) {
      open.pop();
    } else if (!open.length && (stops.includes(ch) || ')]}'.includes(ch))) {
      return i;
    }
  }
  return src.length;
};

/** Every directional icon element, self-closing or paired, with its attributes. */
const findIcons = (src: string) =>
  [...src.matchAll(ICON_TAG)].map((m) => {
    const start = m.index! + m[0].length;
    return { name: m[1]!, index: m.index!, attrs: src.slice(start, scanTo(src, start, '>')) };
  });

/** `isRtl ? A : B` where A or B (parenthesized or not) is a directional icon. */
const findSwaps = (src: string) =>
  [...src.matchAll(/\bisRtl\s*\?/g)]
    .filter((m) => {
      const thenStart = m.index! + m[0].length;
      const colon = scanTo(src, thenStart, ':');
      const elseEnd = scanTo(src, colon + 1, ',;');
      return [src.slice(thenStart, colon), src.slice(colon + 1, elseEnd)].some((branch) =>
        ICON_START.test(branch),
      );
    })
    .map((m) => m.index!);

/**
 * Icons that must not follow the UI direction. Each entry says why.
 */
const EXEMPT: Record<string, string> = {
  // Previous/next page, image and section follow the book's page direction.
  'app/reader/components/PageNavigationButtons.tsx': 'book page direction',
  'app/reader/components/ImageViewer.tsx': 'book page direction',
  'app/reader/components/sidebar/ContentNavBar.tsx': 'book page direction',
  // Arrows sit at the physical left/right edge and scroll by physical offset.
  'app/library/components/GroupItem.tsx': 'physical scroll edge',
  // The system-font sub-list opens to the physical left.
  'components/settings/FontDropDown.tsx': 'physical submenu side',
  // Inside the reader panels, whose `dir` follows the book. `rtl:` also matches
  // under any `dir="rtl"` ancestor, so it would mirror against the layout.
  'app/reader/components/sidebar/Header.tsx': 'reads the UI direction in a book-dir panel',
  'app/reader/components/notebook/Header.tsx': 'reads the UI direction in a book-dir panel',
  'app/reader/components/annotator/DictionaryResultsView.tsx': 'follows the panel it docks into',
};

/**
 * Not mirrored yet: the online catalog's paging chevrons also need logical
 * margins and its carousel an RTL scroll offset, so it moves in its own change.
 */
const OWNED_ELSEWHERE = ['app/opds/'];

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === '__tests__' || name === 'node_modules') return [];
    if (statSync(path).isDirectory()) return walk(path);
    return path.endsWith('.tsx') ? [path] : [];
  });

const files = walk(SRC)
  .map((path) => ({ rel: relative(SRC, path).split('\\').join('/'), path }))
  .filter(({ rel }) => !(rel in EXEMPT))
  .filter(({ rel }) => !OWNED_ELSEWHERE.some((prefix) => rel.startsWith(prefix)));

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

describe('RTL mirroring of directional icons', () => {
  it('mirrors every back/forward arrow and chevron with rtl:-scale-x-100', () => {
    const missing: string[] = [];
    for (const { rel, path } of files) {
      const text = readFileSync(path, 'utf-8');
      for (const icon of findIcons(text)) {
        if (!icon.attrs.includes(MIRROR)) {
          missing.push(`${rel}:${lineOf(text, icon.index)} <${icon.name}>`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('does not swap arrow icons on an isRtl flag', () => {
    const swaps: string[] = [];
    for (const { rel, path } of files) {
      const text = readFileSync(path, 'utf-8');
      for (const index of findSwaps(text)) swaps.push(`${rel}:${lineOf(text, index)}`);
    }
    expect(swaps).toEqual([]);
  });

  it('reads whole opening tags, self-closing or paired', () => {
    const attrs = (src: string) => findIcons(src).map((icon) => icon.attrs);
    expect(attrs(`<MdChevronRight size={18} />`)).toEqual([' size={18} /']);
    expect(attrs(`<IoArrowBack className='rtl:-scale-x-100' />`)[0]).toContain(MIRROR);
    expect(attrs(`<MdArrowBackIosNew\n  size={iconSize22}\n/>`)).toHaveLength(1);
    expect(attrs(`<MdKeyboardArrowLeft />`)).toEqual([]);
    // A callback's `=>` doesn't end the tag before the class that follows it.
    expect(attrs(`<MdArrowBack onClick={() => goBack()} />`)).toHaveLength(1);
    expect(attrs(`<MdArrowBack onClick={() => goBack()} />`)[0]).not.toContain(MIRROR);
    expect(
      attrs(`<MdArrowBack onClick={() => a > b} className='rtl:-scale-x-100' />`)[0],
    ).toContain(MIRROR);
    // Paired tags count too, and their children are not read as attributes.
    expect(attrs(`<MdChevronLeft size={20}>{label}</MdChevronLeft>`)).toEqual([' size={20}']);
    expect(attrs(`<MdChevronLeft className='rtl:-scale-x-100'>x</MdChevronLeft>`)[0]).toContain(
      MIRROR,
    );
  });

  it('finds isRtl icon swaps however the branches are written', () => {
    const swaps = (src: string) => findSwaps(src).length;
    expect(swaps(`{isRtl ? <MdArrowForwardIos /> : <MdArrowBackIosNew />}`)).toBe(1);
    expect(
      swaps(
        `{isRtl ? (\n  <MdArrowForwardIos size={22} />\n) : (\n  <MdArrowBackIosNew size={22} />\n)}`,
      ),
    ).toBe(1);
    expect(swaps(`{isRtl ? (<MdChevronLeft />) : (<MdChevronRight />)}`)).toBe(1);
    expect(swaps(`const BackIcon = isRtl ? MdArrowForwardIos : MdArrowBackIosNew;`)).toBe(1);
    // Only the else branch is an icon.
    expect(swaps(`{isRtl ? null : <MdChevronRight />}`)).toBe(1);
    // Not icons: offsets and labels may still depend on isRtl.
    expect(swaps(`el.scrollBy({ left: isRtl ? -width : width });`)).toBe(0);
    expect(swaps(`const label = isRtl ? _('Next') : _('Previous');`)).toBe(0);
  });
});
