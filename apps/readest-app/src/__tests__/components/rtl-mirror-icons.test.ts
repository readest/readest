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

const DIRECTIONAL_ICON =
  /<((?:Md|Io|IoMd|Fi|Lu|Pi|Hi|Bi|Ri|Tb|Fa)\w*?(?:ArrowBack(?:IosNew|Ios)?|ArrowForward(?:Ios)?|Chevron(?:Left|Right|Back|Forward)))\b([^>]*?)\/>/g;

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
};

/**
 * Files whose icon lines another RTL branch rewrites; they adopt the class
 * when that branch lands, so this branch leaves them alone to avoid a clash.
 */
const OWNED_ELSEWHERE = [
  'app/reader/components/FootnotePopup.tsx',
  'app/reader/components/sidebar/Header.tsx',
  'app/reader/components/notebook/Header.tsx',
  'app/opds/',
];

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
      for (const match of text.matchAll(DIRECTIONAL_ICON)) {
        if (!match[2]!.includes(MIRROR)) {
          missing.push(`${rel}:${lineOf(text, match.index!)} <${match[1]}>`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('does not swap arrow icons on an isRtl flag', () => {
    const swaps: string[] = [];
    for (const { rel, path } of files) {
      const text = readFileSync(path, 'utf-8');
      const pattern = /isRtl\s*\?\s*<?\w*(?:Arrow|Chevron)\w*/g;
      for (const match of text.matchAll(pattern)) {
        swaps.push(`${rel}:${lineOf(text, match.index!)}`);
      }
    }
    expect(swaps).toEqual([]);
  });

  it('catches an unmirrored icon and accepts a mirrored one', () => {
    const scan = (src: string) => [...src.matchAll(DIRECTIONAL_ICON)].map((m) => m[2]!);
    expect(scan(`<MdChevronRight size={18} />`)).toEqual([' size={18} ']);
    expect(scan(`<IoArrowBack className='rtl:-scale-x-100' />`)[0]).toContain(MIRROR);
    expect(scan(`<MdArrowBackIosNew\n  size={iconSize22}\n/>`)).toHaveLength(1);
    expect(scan(`<MdKeyboardArrowLeft />`)).toEqual([]);
  });
});
