import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { markXRayNames, xrayNameAt } from '@/app/reader/utils/xrayNames';

// #8015: names the X-Ray knows are underlined in the page, and a tap on one
// finds it. A custom highlight leaves the book's DOM as it is.
const setPage = (html: string) => {
  document.body.innerHTML = html;
  return document;
};

const marked = () =>
  [...(CSS.highlights.get('xray-names') ?? [])].map((range) => (range as Range).toString());

afterEach(() => {
  CSS.highlights.clear();
  document.body.innerHTML = '';
  document.getElementById('readest-xray-names')?.remove();
});

const decode = async (base64: string) => {
  const bitmap = await createImageBitmap(
    await (await fetch(`data:image/png;base64,${base64}`)).blob(),
  );
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
};

/** The top row where `drawn` has ink that `plain` hasn't: an underline's. */
const underlineTop = (plain: ImageData, drawn: ImageData) => {
  for (let y = 0; y < drawn.height; y++) {
    for (let x = 0; x < drawn.width; x++) {
      const i = (y * drawn.width + x) * 4;
      if (drawn.data[i]! < 128 && plain.data[i]! >= 128) return y;
    }
  }
  return -1;
};

describe('markXRayNames', () => {
  it('underlines whole names and aliases, the longest first', () => {
    const doc = setPage(
      '<p>Alice saw the White Rabbit. Alicea and Rabbits are other words.</p><p>白兔跑了。</p>',
    );
    markXRayNames(doc, ['Alice', 'Rabbit', 'White Rabbit', '白兔']);
    expect(marked()).toEqual(['Alice', 'White Rabbit', '白兔']);
  });

  it('matches a name that a line of the source breaks', () => {
    const doc = setPage('<p>Alice saw the White\n    Rabbit run.</p>');
    markXRayNames(doc, ['White Rabbit']);
    expect(marked()).toEqual(['White\n    Rabbit']);
  });

  it('leaves links and Word Lens hints alone', () => {
    const doc = setPage(
      '<p><a href="#n1">Alice</a> met <ruby>Alice<rt>Alice</rt></ruby> and Alice.</p>',
    );
    markXRayNames(doc, ['Alice']);
    expect(marked()).toEqual(['Alice', 'Alice']);
  });

  it('changes nothing in the page, and clears with no names', () => {
    const doc = setPage('<p>Alice saw the Rabbit.</p>');
    const html = doc.body.innerHTML;
    markXRayNames(doc, ['Alice']);
    expect(doc.body.innerHTML).toBe(html);
    expect(marked()).toEqual(['Alice']);
    markXRayNames(doc, []);
    expect(marked()).toEqual([]);
    expect(xrayNameAt(doc, 0, 0)).toBeNull();
    // Nor does WebKit's offset stay to lower the book's own underlines.
    expect(doc.getElementById('readest-xray-names')).toBeNull();
  });
});

describe('xrayNameAt', () => {
  it('finds the name under a tap, and nothing beside it', () => {
    const doc = setPage('<p style="font-size: 20px">Alice saw the Rabbit.</p>');
    markXRayNames(doc, ['Alice', 'Rabbit']);
    const [alice, rabbit] = [...CSS.highlights.get('xray-names')!] as Range[];
    const at = (range: Range) => {
      const rect = range.getBoundingClientRect();
      return xrayNameAt(doc, rect.left + rect.width / 2, rect.top + rect.height / 2);
    };
    expect(at(alice!)?.toString()).toBe('Alice');
    expect(at(rabbit!)?.toString()).toBe('Rabbit');
    const word = doc.createRange();
    const text = doc.querySelector('p')!.firstChild!;
    word.setStart(text, 10);
    word.setEnd(text, 13);
    expect(at(word)).toBeNull();
  });
});

describe('the underline', () => {
  // WebKit places a highlight's underline by the text's own style, not the
  // highlight's: on iOS and macOS the dots sat on the bottom stroke of
  // Chinese names, where Chromium leaves 0.2em.
  it('sits where the text underlined 0.2em lower would have it', async () => {
    const doc = setPage(
      '<p style="display:inline-block;margin:0;padding:0 4px;font-size:40px;line-height:2;color:#000;background:#fff"><span>苏培盛 Anna</span></p>',
    );
    const p = doc.querySelector('p')!;
    const span = p.querySelector('span')!;
    const shot = async () => decode(await page.screenshot({ element: p, save: false }));
    const plain = await shot();
    span.style.cssText = 'text-decoration: underline dotted; text-underline-offset: 0.2em';
    const expected = underlineTop(plain, await shot());
    span.style.cssText = '';
    markXRayNames(doc, ['苏培盛', 'Anna']);
    const actual = underlineTop(plain, await shot());
    expect(expected, 'the reference underline').toBeGreaterThan(0);
    expect(
      Math.abs(actual - expected),
      `underline at ${actual}, not ${expected}`,
    ).toBeLessThanOrEqual(1);
  });
});
