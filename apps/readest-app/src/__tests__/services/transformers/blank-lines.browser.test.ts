// Some books split paragraphs with `<br /><br />` or blank paragraphs, so the
// Paragraph Margin setting has nothing to act on and a blank line sits between
// every two paragraphs. CSS can't remove those lines: in a standards-mode
// document an empty line keeps the block's full line height, whatever the
// <br> is styled with. The Remove Blank Lines option hides them instead.
import { afterEach, describe, expect, test } from 'vitest';

import { blankLinesTransformer } from '@/services/transformers/blankLines';
import type { TransformContext } from '@/services/transformers/types';
import type { ViewSettings } from '@/types/book';

const LINE = 30;
const iframes: HTMLIFrameElement[] = [];

afterEach(() => {
  for (const iframe of iframes.splice(0)) iframe.remove();
});

// Loads the section as XHTML, as an EPUB chapter is, and returns the top of
// every line of text in it.
const lineTops = async (body: string, removeBlankLines = true) => {
  const html = await blankLinesTransformer.transform({
    bookKey: 'book',
    viewSettings: { removeBlankLines } as ViewSettings,
    userLocale: 'zh',
    isFixedLayout: false,
    content:
      '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title>' +
      `<style>body { margin: 0; font-size: 20px; line-height: ${LINE}px } p { margin: 0 }</style>` +
      `</head><body>${body}</body></html>`,
    transformers: ['blankLines'],
  } satisfies TransformContext);
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'width: 600px; height: 600px; border: 0';
  document.body.appendChild(iframe);
  iframes.push(iframe);
  const url = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  await new Promise((resolve) => {
    iframe.onload = resolve;
    iframe.src = url;
  });
  URL.revokeObjectURL(url);
  const doc = iframe.contentDocument!;
  expect(doc.compatMode).toBe('CSS1Compat');
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const tops: number[] = [];
  const range = doc.createRange();
  while (walker.nextNode()) {
    if (!walker.currentNode.nodeValue!.trim()) continue;
    range.selectNodeContents(walker.currentNode);
    tops.push(Math.round(range.getClientRects()[0]!.top / LINE));
  }
  return tops;
};

// From the reader's report: every paragraph opens with two <br />s.
const REPORTED =
  '<div><br /><br />　　擒龍客瞥了對方一眼。<br /><br />　　玉郎君伸手向外一指。' +
  '<br /><br />　　擒龍客扭頭向外瞧。</div>';

describe('Remove Blank Lines', () => {
  test('the reported section has a blank line before every paragraph', async () => {
    expect(await lineTops(REPORTED, false)).toEqual([2, 4, 6]);
  });

  test('paragraphs split by <br /><br /> sit on consecutive lines', async () => {
    expect(await lineTops(REPORTED)).toEqual([0, 1, 2]);
  });

  test('a single <br /> still starts a new line', async () => {
    expect(await lineTops('<p>a<br/>b<br/><br/>c</p>')).toEqual([0, 1, 2]);
  });

  test('blank paragraphs take no space', async () => {
    const body = '<p>a</p><p>　</p><p>b</p><p><br/></p><p>c</p><p>&#160;</p><p>d</p>';
    expect(await lineTops(body, false)).toEqual([0, 2, 4, 6]);
    expect(await lineTops(body)).toEqual([0, 1, 2, 3]);
  });
});
