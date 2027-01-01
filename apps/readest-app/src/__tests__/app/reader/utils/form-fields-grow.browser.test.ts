import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { growToText } from '@/app/reader/utils/formFields';

// #10222: a textarea in a book grows with what is typed in it.
describe('growToText', () => {
  const PAGE = 500;
  let field: HTMLTextAreaElement;

  const make = (css = '') => {
    document.body.innerHTML = `<textarea rows="3" style="width: 200px; line-height: 20px; ${css}"></textarea>`;
    field = document.querySelector('textarea')!;
  };
  const write = (lines: number) => {
    field.value = Array.from({ length: lines }, (_, i) => `line ${i}`).join('\n');
    growToText(field);
  };
  const hidden = () => field.scrollHeight - field.clientHeight;

  beforeEach(() => document.documentElement.style.setProperty('--available-height', `${PAGE}`));
  afterEach(() => {
    document.documentElement.removeAttribute('style');
    document.body.innerHTML = '';
  });

  test.each(['content-box', 'border-box'])('shows all its text (%s)', (sizing) => {
    make(`box-sizing: ${sizing}; padding: 8px; border: 3px solid`);
    const before = field.offsetHeight;
    write(2);
    expect(field.offsetHeight).toBe(before);
    write(9);
    expect(hidden()).toBe(0);
    // No taller than the text either.
    expect(field.clientHeight).toBe(9 * 20 + 16);
  });

  test('stops at most of a page, so that the question stays beside it', () => {
    make();
    write(60);
    expect(field.offsetHeight).toBeLessThanOrEqual(PAGE * 0.8 + 10);
    expect(field.offsetHeight).toBeGreaterThan(PAGE * 0.7);
    expect(hidden()).toBeGreaterThan(0);
  });

  test('still fits once the page is lower, as when a phone is turned', () => {
    make();
    write(15);
    expect(field.offsetHeight).toBeGreaterThan(300);
    document.documentElement.style.setProperty('--available-height', '300');
    expect(field.offsetHeight).toBeLessThanOrEqual(300 * 0.8 + 10);
  });

  test('waits for the page to be laid out', () => {
    make();
    document.documentElement.removeAttribute('style');
    write(9);
    expect(field.style.height).toBe('');
  });

  test('keeps a size the reader or the book gave it', () => {
    make();
    // Dragging the corner writes the height into the style.
    field.style.height = '450px';
    write(2);
    expect(field.style.height).toBe('450px');
    write(60);
    expect(field.style.height).toBe('450px');
  });
});
