import { describe, expect, test } from 'vitest';

import { blankLinesTransformer } from '@/services/transformers/blankLines';
import type { TransformContext } from '@/services/transformers/types';
import type { ViewSettings } from '@/types/book';

const transform = (body: string, removeBlankLines = true) =>
  blankLinesTransformer.transform({
    bookKey: 'book',
    viewSettings: { removeBlankLines } as ViewSettings,
    userLocale: 'en',
    isFixedLayout: false,
    content: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`,
    transformers: ['blankLines'],
  } satisfies TransformContext);

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

// The `class` of every element the transformer hid, in document order.
const hidden = async (body: string) =>
  [...parse(await transform(body)).body.querySelectorAll('*')]
    .filter((el) => /display:\s*none/.test(el.getAttribute('style') ?? ''))
    .map((el) => el.getAttribute('class'));

describe('blankLinesTransformer', () => {
  test.each([
    ['a second <br/> in a row', 'a<br class="1"/><br class="2"/>b', ['2']],
    ['unclosed <br> tags', 'a<br class="1"><br class="2">b', ['2']],
    ['<br/>s split by a newline', 'a<br class="1"/>\n  <br class="2"/>b', ['2']],
    ['a run of three', 'a<br class="1"/><br class="2"/><br class="3"/>b', ['2', '3']],
    ['a <br/> opening a paragraph', '<p><br class="1"/>a</p>', ['1']],
    ['the reporter’s leading pair', '<div><br class="1"/><br class="2"/>　　a</div>', ['1', '2']],
    ['a <br/> after a heading', '<h3>t</h3>\n<br class="1"/>a', ['1']],
    ['a <br/> between paragraphs', '<p>a</p><br class="1"/><p>b</p>', ['1']],
    ['an ideographic-space paragraph', '<p class="p">　</p>', ['p']],
    ['a paragraph holding a <br/>', '<p class="p"><br/></p>', ['p']],
    ['an &nbsp; paragraph', '<p class="p">&nbsp;</p>', ['p']],
    ['a &#160; paragraph', '<p class="p">&#160;</p>', ['p']],
    ['a div of spaces and a <br/>', '<div class="d"> <br/> </div>', ['d']],
    ['a blank span in a paragraph', '<p class="p"><span>　</span></p>', ['p']],
    ['a <br/> after a blank paragraph', '<p class="p">　</p><br class="1"/>a', ['p', '1']],
    ['a <br/> after a blank div', '<div class="d"><br/></div>\n<br class="1"/>a', ['d', '1']],
  ])('hides %s', async (_name, body, expected) => {
    expect(await hidden(body)).toEqual(expected);
  });

  test.each([
    ['a single line break', 'a<br class="1"/>b'],
    ['a <br/> leading an inline element', 'a<span><br class="1"/>b</span>'],
    ['a <br/> after text and an ideographic space', 'a<br class="1"/>　<br class="2"/>b'],
    ['a paragraph of text', '<p class="p">a</p>'],
    ['a paragraph holding an image', '<p class="p"><img src="x.png"/></p>'],
    ['a blank paragraph that is a link target', '<p class="p" id="x">　</p>'],
    ['a paragraph holding an anchor', '<p class="p"><a id="x"></a></p>'],
  ])('keeps %s', async (_name, body) => {
    expect(await hidden(body)).toEqual([]);
  });

  test('adds to an existing style attribute', async () => {
    const html = await transform('a<br/><br style="color: red"/>b');
    expect(html).toContain('<br style="color: red;display:none!important"/>');
  });

  // Highlights, bookmarks and the reading position are CFIs, which count
  // elements and text nodes; KOReader sync counts paragraphs.
  test('keeps every element and text node in place', async () => {
    const body = '<h3>t</h3><br/><br/>　　a<br/><br/>　　b<br/>c<p>　</p><p><br/></p><p>d</p>';
    const shape = (html: string) =>
      [...parse(html).body.querySelectorAll('*')].map((el) => [
        el.localName,
        [...el.childNodes].map((n) => n.nodeName + (n.nodeType === 3 ? n.nodeValue : '')),
      ]);
    expect(shape(await transform(body))).toEqual(shape(await transform(body, false)));
  });

  test('leaves the section unchanged when the option is off', async () => {
    const body = 'a<br/><br/>b<p>　</p>';
    const ctxContent = await transform(body, false);
    expect(ctxContent).toContain('a<br/><br/>b<p>　</p>');
  });
});
