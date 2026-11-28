import { afterEach, describe, expect, it } from 'vitest';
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
});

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
