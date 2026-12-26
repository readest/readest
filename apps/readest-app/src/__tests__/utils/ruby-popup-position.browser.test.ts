import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { getPosition } from '@/utils/sel';

// readest#9388: a drag that ends just past a ruby word ends in its <rt>. The
// furigana is a box of its own beside the line, and a popup anchored to it
// covered the word.

const CELL = { left: 0, top: 0, right: 800, bottom: 600 };

const open = async (writingMode: string) => {
  await page.viewport(CELL.right, CELL.bottom);
  const frame = document.createElement('iframe');
  frame.style.cssText = `position:fixed;inset:0;width:${CELL.right}px;height:${CELL.bottom}px;border:0`;
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  frame.srcdoc = `<!doctype html><html lang="ja" style="writing-mode: ${writingMode}">
    <body style="margin: 200px; font: 20px/2 serif">
      <p>吾輩は<ruby>猫<rt>ねこ</rt></ruby>である。</p>
    </body></html>`;
  document.body.append(frame);
  await loaded;
  const doc = frame.contentDocument!;
  const ruby = doc.querySelector('ruby')!;
  const [before, after] = [ruby.previousSibling!, ruby.nextSibling!];
  const [word, reading] = [ruby.firstChild!, ruby.querySelector('rt')!.firstChild!];
  const place = (start: [Node, number], end: [Node, number]) => {
    const range = doc.createRange();
    range.setStart(...start);
    range.setEnd(...end);
    return getPosition(range, CELL, 10, writingMode !== 'horizontal-tb');
  };
  return { before, word, reading, after, place };
};

describe('popup position beside ruby text (browser)', () => {
  afterEach(() => document.querySelector('iframe')?.remove());

  it('sits below the word, not its furigana, when a selection ends with it', async () => {
    const { before, word, reading, place } = await open('horizontal-tb');
    const atWord = place([before, 1], [word, 1]);
    expect(atWord.dir).toBe('down');
    expect(place([before, 1], [reading, 2])).toEqual(atWord);
  });

  it('sits beside the line, not its furigana, when a vertical selection starts in it', async () => {
    const { word, reading, after, place } = await open('vertical-rl');
    const { point, dir } = place([reading, 0], [after, 3]);
    expect({ x: point.x, dir }).toEqual({ x: place([word, 0], [after, 3]).point.x, dir: 'left' });
  });

  it('still finds a selection of furigana alone', async () => {
    const { reading, place } = await open('horizontal-tb');
    expect(place([reading, 0], [reading, 2]).point.x).toBeGreaterThan(200);
  });
});
