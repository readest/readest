// An imported family made of two variable files, roman and italic (#8851):
// italic text takes the italic file and upright text the roman one, whichever
// was mounted last, and bold still comes from the weight axis of each.
import { afterEach, describe, expect, it } from 'vitest';
import { type CustomFont, mountCustomFont } from '@/styles/fonts';

const TEXT = 'a fine affair of fluffy giraffes';
const mounted: HTMLElement[] = [];

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

const loadFont = async (id: string, family: string, file: string, style: string) => {
  const blob = await (await fetch(`/fonts/${file}`)).blob();
  const font: CustomFont = {
    id,
    name: id,
    path: file,
    family,
    style,
    weight: 400,
    variable: true,
    blobUrl: URL.createObjectURL(blob),
  };
  return font;
};

const mount = (font: CustomFont) => {
  mountCustomFont(document, font);
  mounted.push(document.getElementById(`custom-font-${font.id}`)!);
};

const widthOf = async (family: string, style: string, weight: number) => {
  const span = document.createElement('span');
  span.style.cssText = `font: ${style} ${weight} 40px "${family}", monospace; white-space: nowrap;`;
  span.textContent = TEXT;
  document.body.append(span);
  mounted.push(span);
  await document.fonts.load(span.style.font, TEXT);
  return span.getBoundingClientRect().width;
};

describe.each([
  { order: 'roman first', italicFirst: false },
  { order: 'italic first', italicFirst: true },
])('a roman and an italic variable file of one family, $order', ({ italicFirst }) => {
  it('renders each style with its own file', async () => {
    const roman = await loadFont('pair-roman', 'Pair', 'InterVariable.woff2', 'normal');
    const italic = await loadFont('pair-italic', 'Pair', 'InterVariable-Italic.woff2', 'italic');
    for (const font of italicFirst ? [italic, roman] : [roman, italic]) mount(font);
    // Each file alone, as the reference for its own glyphs.
    mount({ ...roman, id: 'only-roman', family: 'OnlyRoman' });
    mount({ ...italic, id: 'only-italic', family: 'OnlyItalic' });

    for (const weight of [400, 700]) {
      const romanWidth = await widthOf('OnlyRoman', 'normal', weight);
      const italicWidth = await widthOf('OnlyItalic', 'italic', weight);
      expect(italicWidth).not.toBeCloseTo(romanWidth, 0);
      expect(await widthOf('Pair', 'normal', weight)).toBeCloseTo(romanWidth, 1);
      expect(await widthOf('Pair', 'italic', weight)).toBeCloseTo(italicWidth, 1);
    }
    // Bold is the font's own weight axis, not the regular weight emboldened.
    expect(await widthOf('Pair', 'italic', 700)).toBeGreaterThan(
      (await widthOf('Pair', 'italic', 400)) + 5,
    );
  });
});
