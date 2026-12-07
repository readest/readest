import { afterEach, describe, expect, it } from 'vitest';
import { ignoreTableCellPercentInsets } from '@/utils/style';

// The classic CSS vertical-centering recipe, as the reporter's book uses it
// around each chapter cover: a clipping table as tall as the page, a cell that
// centers its content, and an inner box with `top: -50%` meant for Internet
// Explorer alone. WebKit and Gecko leave the inner box in place, since the
// cell's height is left to the table; Chromium moved it up by half the page,
// so the clipping table cut off the top of the cover (readest#7953).
const COVER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="768" height="1024"><rect width="768" height="1024" fill="#933"/></svg>',
)}`;

const RECIPE = `
  body, html { height: 100%; margin: 0; }
  #warp1 { height: 100%; overflow: hidden; position: relative; width: 100%; }
  #warp1[id] { display: table; position: static; }
  #center1 { position: absolute; top: 50%; } /* for explorer only*/
  #center1[id] { display: table-cell; vertical-align: middle; position: static; text-align: center; }
  #main1 { position: relative; top: -50%; margin: 0 auto; } /* for explorer only */
  img { max-width: 100%; max-height: 100%; }`;

const COVER_PAGE = `<div id="warp1"><div id="center1"><div id="main1"><img alt="cover" src="${COVER}"/></div></div></div>`;

let frame: HTMLIFrameElement | null = null;

afterEach(() => {
  frame?.remove();
  frame = null;
});

const load = async (css: string, body = COVER_PAGE) => {
  const html = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title></title><style>${css}</style></head>
  <body>${body}</body>
</html>`;
  frame = document.createElement('iframe');
  Object.assign(frame.style, { width: '400px', height: '860px', border: '0' });
  frame.src = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
  const loaded = new Promise((r) => frame!.addEventListener('load', r, { once: true }));
  document.body.appendChild(frame);
  await loaded;
  const doc = frame.contentDocument!;
  await Promise.all([...doc.images].map((img) => img.decode()));
  return doc;
};

const top = (doc: Document, selector: string) =>
  doc.querySelector(selector)!.getBoundingClientRect().top;

describe('ignoreTableCellPercentInsets', () => {
  it.each([
    ['a stylesheet top', RECIPE, COVER_PAGE],
    ['a stylesheet bottom', RECIPE.replace('top: -50%; margin', 'bottom: 50%; margin'), COVER_PAGE],
    [
      'an inline top',
      RECIPE.replace('#main1 { position: relative; top: -50%;', '#main1 {'),
      COVER_PAGE.replace('id="main1"', 'id="main1" style="position: relative; top: -50%"'),
    ],
  ])('keeps a centered cover whole when the recipe uses %s', async (_, css, body) => {
    const doc = await load(css, body);
    ignoreTableCellPercentInsets(doc);
    const page = doc.querySelector('#warp1')!.getBoundingClientRect();
    const cover = doc.querySelector('img')!.getBoundingClientRect();
    expect(cover.top).toBeGreaterThanOrEqual(page.top);
    expect(cover.bottom).toBeLessThanOrEqual(page.bottom);
    // its box centered in the page, as WebKit and Gecko show it
    const box = doc.querySelector('#main1')!.getBoundingClientRect();
    expect(box.top - page.top).toBeCloseTo(page.bottom - box.bottom, 0);
  });

  // Where the engines agree, the book's offset stays
  it.each([
    ['a cell with its own height', `${RECIPE} #center1[id] { height: 860px; }`, COVER_PAGE],
    ['a length offset', RECIPE.replace('top: -50%', 'top: -100px'), COVER_PAGE],
    [
      'a box that is not a table cell',
      '#box { height: 400px; } #inner { position: relative; top: -50%; }',
      '<div id="box"><div id="inner">Text</div></div>',
    ],
  ])('leaves the offset in %s', async (_, css, body) => {
    const doc = await load(css, body);
    const inner = doc.querySelector('#main1, #inner')!;
    const before = top(doc, '#main1, #inner');
    ignoreTableCellPercentInsets(doc);
    expect(top(doc, '#main1, #inner')).toBe(before);
    expect((inner as HTMLElement).style.top).toBe('');
  });
});
