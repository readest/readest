import { describe, expect, it, vi } from 'vitest';
import {
  fetchNovelToc,
  isNovelImportCancelled,
  MAX_NOVEL_CHAPTERS,
} from '@/services/novel/novelImport';

const BASE = 'https://novels.example.org';
const LIST = `${BASE}/novel/lantern`;

interface Site {
  total: number;
  perPage?: number;
  newestFirst?: boolean;
  /** Where the "Latest chapters" box sits, or whether only the first page has it. */
  box?: 'before' | 'after' | 'first page only';
  /** Address of page n of the list. */
  page?: (n: number) => string;
  /** The markup that leads from page n to the others. */
  pager?: (n: number, last: number, page: (n: number) => string) => string;
  chapter?: (n: number) => string;
  extra?: string;
}

const numbered: NonNullable<Site['pager']> = (n, last, page) =>
  Array.from({ length: last }, (_, i) => i + 1)
    .filter((k) => k !== n)
    .map((k) => `<a href="${page(k)}">${k}</a>`)
    .join(' ');

/** A made-up site whose chapter list is split over pages, as url -> html. */
const site = ({
  total,
  perPage = 40,
  newestFirst = false,
  box,
  page = (n) => (n === 1 ? LIST : `${LIST}/${n}`),
  pager = numbered,
  chapter = (n) => `/novel/lantern/chapter-${n}`,
  extra = '',
}: Site): Record<string, string> => {
  const link = (n: number) => `<li><a href="${chapter(n)}">Chapter ${n}: Part ${n}</a></li>`;
  const all = Array.from({ length: total }, (_, i) => (newestFirst ? total - i : i + 1));
  const last = Math.ceil(total / perPage);
  const latest = `<div class="latest"><h3>Latest</h3><ul>${Array.from({ length: Math.min(12, total) }, (_, i) => link(total - i)).join('')}</ul></div>`;
  return Object.fromEntries(
    Array.from({ length: last }, (_, i) => i + 1).map((n) => [
      page(n),
      `<html><head><title>Lantern</title><meta property="og:title" content="Lantern"/>
<meta property="og:novel:author" content="A. Writer"/></head><body>
<a href="${chapter(1)}">Start reading</a>${extra}
${box === 'before' || (box === 'first page only' && n === 1) ? latest : ''}
<ul id="list">${all
        .slice((n - 1) * perPage, n * perPage)
        .map(link)
        .join('')}</ul>
${box === 'after' ? latest : ''}
<div class="pages">${pager(n, last, page)}</div></body></html>`,
    ]),
  );
};

const serve = (pages: Record<string, string>) =>
  vi.fn(async (url: string) => {
    const html = pages[url];
    if (html === undefined) throw new Error(`unexpected fetch: ${url}`);
    return { html, finalUrl: url };
  });

const numbersOf = (toc: { chapters: { title: string }[] }) =>
  toc.chapters.map(({ title }) => Number(/^Chapter ([0-9]+): Part/.exec(title)?.[1]));
const upTo = (total: number) => Array.from({ length: total }, (_, i) => i + 1);

describe('a chapter list split over several pages (#10076)', () => {
  it('reads every page of the list in order', async () => {
    const fetchPage = serve(site({ total: 300 }));
    const toc = await fetchNovelToc(LIST, { fetchPage });
    expect(numbersOf(toc)).toEqual(upTo(300));
    expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([
      LIST,
      ...[2, 3, 4, 5, 6, 7, 8].map((n) => `${LIST}/${n}`),
    ]);
    expect(toc).toMatchObject({ title: 'Lantern', author: 'A. Writer' });
  });

  it.each<[string, string, Partial<Site>]>([
    [
      'a page menu',
      LIST,
      {
        pager: (_n, last, page) =>
          `<select>${upTo(last)
            .map(
              (k) =>
                `<option value="${page(k).replace(BASE, '')}">Chapter ${k * 40 - 39} - ${k * 40}</option>`,
            )
            .join('')}</select>`,
      },
    ],
    [
      'page links named after their chapters',
      LIST,
      {
        pager: (n, last, page) =>
          upTo(last)
            .filter((k) => k !== n)
            .map((k) => `<a href="${page(k)}">Chapter ${k * 40 - 39} - ${k * 40}</a>`)
            .join(''),
      },
    ],
    [
      'a next link in the head',
      LIST,
      { pager: (n, last, page) => (n < last ? `<link rel="next" href="${page(n + 1)}">` : '') },
    ],
    [
      'an arrow',
      LIST,
      {
        pager: (n, last, page) => (n < last ? `<a href="${page(n + 1)}"><svg></svg></a>` : ''),
      },
    ],
    ['?page=2', LIST, { page: (n) => (n === 1 ? LIST : `${LIST}?page=${n}`) }],
    [
      '?id=7&p=2',
      `${BASE}/list.php?id=7`,
      { page: (n) => `${BASE}/list.php?id=7${n === 1 ? '' : `&p=${n}`}` },
    ],
    [
      'pages counted from 0',
      LIST,
      {
        page: (n) => (n === 1 ? LIST : `${LIST}?page=${n - 1}`),
      },
    ],
    ['/page/2/', `${LIST}/`, { page: (n) => (n === 1 ? `${LIST}/` : `${LIST}/page/${n}/`) }],
    [
      'index_2.html',
      `${BASE}/book/12/`,
      {
        page: (n) => (n === 1 ? `${BASE}/book/12/` : `${BASE}/book/12/index_${n}.html`),
        chapter: (n) => `/book/12/${9000 + n}.html`,
      },
    ],
    [
      '/index/12/2/ from /index/12/1/',
      `${BASE}/index/12/1/`,
      { page: (n) => `${BASE}/index/12/${n}/` },
    ],
    ['12_2/', `${BASE}/12/`, { page: (n) => (n === 1 ? `${BASE}/12/` : `${BASE}/12_${n}/`) }],
  ])('finds the next page through %s', async (_name, url, options) => {
    const toc = await fetchNovelToc(url, { fetchPage: serve(site({ total: 100, ...options })) });
    expect(numbersOf(toc)).toEqual(upTo(100));
  });

  it.each([
    [false, 'before'],
    [false, 'after'],
    [false, 'first page only'],
    [true, 'before'],
    [true, 'after'],
    [true, 'first page only'],
    [true, undefined],
  ] as const)('puts chapters in reading order (newest first: %s, latest box: %s)', async (newestFirst, box) => {
    // The last page has 20, 4, 1 and 12 chapters: more, fewer and as many as the box.
    for (const total of [100, 84, 81, 92]) {
      const toc = await fetchNovelToc(LIST, {
        fetchPage: serve(site({ total, newestFirst, box })),
      });
      expect(numbersOf(toc)).toEqual(upTo(total));
    }
  });

  it('reads on when the first page has a second address', async () => {
    const pages = site({
      total: 100,
      page: (n) => (n === 1 ? LIST : `${LIST}?page=${n}`),
      pager: (_n, last) =>
        `<select>${upTo(last)
          .map((k) => `<option value="?page=${k}">Page ${k}</option>`)
          .join('')}</select>`,
    });
    pages[`${LIST}?page=1`] = pages[LIST]!;
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(100));
  });

  it('reads a list opened at a later page from there on, if its address says so', async () => {
    const pages = site({ total: 200, page: (n) => (n === 1 ? LIST : `${LIST}?page=${n}`) });
    const toc = await fetchNovelToc(`${LIST}?page=3`, { fetchPage: serve(pages) });
    expect(numbersOf(toc)).toEqual(upTo(200).slice(80));
    // `/3` is as likely another novel's id, so that page is read alone.
    const fetchPage = serve(site({ total: 200 }));
    expect(numbersOf(await fetchNovelToc(`${LIST}/3`, { fetchPage }))).toEqual(upTo(120).slice(80));
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('keeps a chapter that every page shows at the top', async () => {
    const pages = site({ total: 100, box: 'before' });
    for (const [url, html] of Object.entries(pages)) {
      pages[url] = html.replace(
        '<ul id="list">',
        '$&<li><a href="/novel/lantern/chapter-0">Prologue</a></li>',
      );
    }
    const toc = await fetchNovelToc(LIST, { fetchPage: serve(pages) });
    expect(toc.chapters[0]!.title).toBe('Prologue');
    expect(numbersOf({ chapters: toc.chapters.slice(1) })).toEqual(upTo(100));
  });

  it.each(
    [false, true].flatMap((newestFirst) =>
      (['before', 'after'] as const).flatMap((box) =>
        [1, 2, 3].map((shifted) => [newestFirst, box, shifted] as const),
      ),
    ),
  )('keeps the order when the latest box moves (newest first: %s, box: %s, on page %s)', async (newestFirst, box, shifted) => {
    const pages = site({ total: 100, newestFirst, box });
    const url = Object.keys(pages)[shifted - 1]!;
    pages[url] = pages[url]!.replace('<body>', '<body><div>Notice</div>');
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(100));
  });

  it('keeps a chapter of the list with an address unlike the others', async () => {
    const pages = site({
      total: 100,
      chapter: (n) =>
        [1, 25, 50, 100].includes(n) ? `/extra/${n}.html` : `/novel/lantern/chapter-${n}`,
    });
    for (const [i, url] of Object.keys(pages).entries()) {
      // Two volumes on the first page, and links to other novels on all.
      if (!i)
        pages[url] = pages[url]!.replace(
          '<li><a href="/novel/lantern/chapter-21">',
          '</ul><h3>Volume 2</h3><ul>$&',
        );
      const links = upTo(6).map(
        (n) => `<p><a href="/novel/tide-${i}/chapter-${n}">Chapter ${n}: Tide</a></p>`,
      );
      pages[url] = pages[url]!.replace('<div class="pages">', `${links.join('')}$&`);
    }
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(100));
  });

  it.each([
    100, 82,
  ])('leaves out another novel linked in the element with the %i chapters', async (total) => {
    const pages = site({ total });
    for (const [i, url] of Object.keys(pages).entries()) {
      pages[url] = pages[url]!.replaceAll(/<(\/?)li>/g, '<$1p>')
        .replace('<ul id="list">', '<div>')
        .replace(
          '</ul>',
          `<div><a href="/novel/harbor/chapter-${900 + i}">Chapter ${900 + i}: Part ${i}</a></div></div>`,
        );
    }
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(total));
  });

  it('keeps a short last volume whose chapters are all in the latest box', async () => {
    const pages = site({ total: 100, box: 'before' });
    pages[`${LIST}/3`] = pages[`${LIST}/3`]!.replace(
      /(<ul id="list">.*)(<li><a href="\/novel\/lantern\/chapter-98">)/s,
      '$1</ul><h3>Volume 3</h3><ul>$2',
    );
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(100));
  });

  // The latest chapters are the first list of page 1, the chapters that of page 3.
  // One link has the same place in both: 82 of 83 chapters, and 81 of 81.
  it.each([
    83, 81,
  ])('keeps a chapter with the place of a latest one (%i chapters)', async (total) => {
    const pages = site({ total, box: 'first page only' });
    pages[LIST] = pages[LIST]!.replace(/<div class="latest"><h3>Latest<\/h3>(.*?)<\/div>/, '$1');
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(total));
  });

  it('keeps a volume that starts near the end of a page', async () => {
    const pages = site({ total: 80 });
    pages[LIST] = pages[LIST]!.replace(
      '<li><a href="/novel/lantern/chapter-37">',
      '</ul><h3>Volume 2</h3><ul><li><a href="/novel/lantern/chapter-37">',
    );
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(80));
  });

  it.each([
    LIST,
    `${LIST}/chapters`,
  ])('leaves out the chapters of other novels that a page recommends (%s)', async (list) => {
    const pages = site({ total: 84, page: (n) => (n === 1 ? list : `${list}?page=${n}`) });
    for (const [i, url] of Object.keys(pages).entries()) {
      const recommended = upTo(6).map(
        (n) => `<p><a href="/novel/harbor-${i}/chapter-${n}">Chapter ${n}: Harbor</a></p>`,
      );
      pages[url] = pages[url]!.replace('<div class="pages">', `${recommended.join('')}$&`);
    }
    const toc = await fetchNovelToc(list, { fetchPage: serve(pages) });
    expect(toc.chapters.filter(({ url }) => url.includes('harbor'))).toEqual([]);
    expect(numbersOf(toc)).toEqual(upTo(84));
  });

  it('leaves them out of a page with two volumes too', async () => {
    const pages = site({ total: 80 });
    for (const [i, url] of Object.keys(pages).entries()) {
      const links = (novel: string) =>
        upTo(6).map(
          (n) => `<p><a href="/novel/${novel}/chapter-${n}">Chapter ${n}: Harbor</a></p>`,
        );
      pages[url] = pages[url]!.replace(
        `<li><a href="/novel/lantern/chapter-${i * 40 + 21}">`,
        `</ul><h3>Volume 2</h3><ul>$&`,
      ).replace(
        '<div class="pages">',
        `${links('harbor').join('')}${links(`tide-${i}`).join('')}$&`,
      );
    }
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(80));
  });

  it('finds the list when only a link beside it names the novel', async () => {
    const pages = site({ total: 120, chapter: (n) => `/chapter/${9000 + n}.html` });
    for (const [i, url] of Object.keys(pages).entries()) {
      pages[url] = pages[url]!.replace(
        '<div class="pages">',
        `<p><a href="/novel/lantern/notes/${i}">Chapter ${i + 1} notes</a></p>$&`,
      );
    }
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(120));
  });

  it('leaves out the chapters of other novels that share a folder with this one', async () => {
    const pages = site({ total: 120, chapter: (n) => `/chapter/${9000 + n}.html` });
    for (const [i, url] of Object.keys(pages).entries()) {
      const recommended = upTo(6).map(
        (n) => `<p><a href="/chapter/${100 * i + n}.html">Chapter ${n}: Harbor</a></p>`,
      );
      pages[url] = pages[url]!.replace('<div class="pages">', `${recommended.join('')}$&`);
    }
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage: serve(pages) }))).toEqual(upTo(120));
  });

  it('tells chapters from pages when both are in the query', async () => {
    const list = `${BASE}/list.php?id=7`;
    const pages = site({
      total: 100,
      page: (n) => (n === 1 ? list : `${list}&page=${n}`),
      chapter: (n) => `/list.php?id=7&p=${n}`,
    });
    expect(numbersOf(await fetchNovelToc(list, { fetchPage: serve(pages) }))).toEqual(upTo(100));
  });

  it('starts with the chapters of the first page, so a novel saved from it can be updated', async () => {
    const pages = site({ total: 100 });
    const first = await fetchNovelToc(LIST, {
      fetchPage: serve({ [LIST]: pages[LIST]!.replace(/<div class="pages">.*?<\/div>/s, '') }),
    });
    const toc = await fetchNovelToc(LIST, { fetchPage: serve(pages) });
    expect(first.chapters).toHaveLength(40);
    expect(toc.chapters.slice(0, 40)).toEqual(first.chapters);
  });

  it('reads the further pages of a blog with its unnumbered posts', async () => {
    const list = `${BASE}/category/lantern/`;
    const post = (day: number, title: string) =>
      `<h2><a href="/2025/0${1 + (day % 7)}/${10 + day}/${title.toLowerCase().replace(/ /g, '-')}/">${title}</a></h2>`;
    const titles = [
      'Prologue',
      ...upTo(9).map((n) => `Chapter ${n}`),
      'Interlude',
      ...upTo(4).map((n) => `Chapter ${n + 9}`),
      'Epilogue',
    ];
    const newest = titles.map((title, i) => post(i, title)).reverse();
    const page = (n: number) =>
      `<html><head><title>Lantern</title></head><body><main>${newest.slice(n * 7 - 7, n * 7).join('')}</main>
<aside>${newest.slice(0, 5).join('')}</aside><a href="${list}page/${n + 1}/">Older posts</a></body></html>`;
    const fetchPage = serve({
      [list]: page(1),
      [`${list}page/2/`]: page(2),
      [`${list}page/3/`]: page(3).replace(/<a href="[^"]*page.*?<\/a>/, ''),
      // The weak title and author are looked for on the first chapter.
      [`${BASE}/2025/01/10/prologue/`]: '<html><body></body></html>',
    });
    const toc = await fetchNovelToc(list, { fetchPage });
    expect(toc.chapters.map(({ title }) => title)).toEqual(titles);
  });

  it.each<[string, string, Partial<Site>]>([
    ['no page links', LIST, {}],
    // Chapters whose address is the list's and a number.
    ['chapters numbered like pages', LIST, { chapter: (n) => `/novel/lantern/${n}` }],
    [
      'chapters numbered like pages in the query',
      `${BASE}/list.php?id=7`,
      { chapter: (n) => `/list.php?id=7&p=${n}` },
    ],
    [
      'links to other novels, their pages and this novel’s other pages',
      LIST,
      {
        extra: `<a href="/novel/lantern-2">Lantern 2</a><a href="/novel/lantern_2">Lantern II</a>
<a href="/novel/2">2</a><a href="/novel/harbor/2">2</a><a href="/novel/harbor?page=2">2</a>
<a rel="next" href="/novel/harbor">Next</a><a href="/novel/lantern/chapter-2">Next</a>
<a href="/novel/lantern/reviews/2">2</a><a href="/novel/lantern/comment-page-2">2</a>
<a href="/novel/lantern?comment_page=2">2</a>
<a href="https://elsewhere.example.org/novel/lantern/2">2</a>`,
      },
    ],
    [
      'a menu of bare numbers',
      `${LIST}/`,
      { extra: '<select><option value="1">1</option><option value="2">2</option></select>' },
    ],
    [
      'an id like the ones of other novels',
      `${BASE}/novel/1`,
      { extra: '<a href="/novel/2">2</a><a href="/novel/3">3</a>' },
    ],
    [
      'other novels and posts at the root of the site',
      `${BASE}/`,
      { extra: '<a href="/2">2</a><a href="/?p=2">2</a>' },
    ],
  ])('makes no further request for a list with %s', async (_name, url, options) => {
    const fetchPage = serve(site({ total: 40, page: () => url, pager: () => '', ...options }));
    const toc = await fetchNovelToc(url, { fetchPage });
    expect(numbersOf(toc)).toEqual(upTo(40));
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<Site>]>([
    ['one folder', {}],
    ['a folder for each chapter', { chapter: (n) => `/chapter/${900 + n}/part-${n}` }],
  ])('keeps a complete list whose comments have pages (%s)', async (_name, options) => {
    const pages = [1, 2, 3].map(
      (n) =>
        site({
          total: 40,
          ...options,
          pager: () => `<a href="/novel/harbor/chapter-${n}">Chapter ${n}: Harbor</a>
<a href="?page=2">2</a><a href="?page=3">3</a>`,
        })[LIST]!,
    );
    const fetchPage = serve({ [LIST]: pages[0]!, [`${LIST}?page=2`]: pages[1]! });
    expect(numbersOf(await fetchNovelToc(LIST, { fetchPage }))).toEqual(upTo(40));
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it.each<[string, (pages: Record<string, string>) => string]>([
    [
      'has no chapters',
      () => '<html><body><p>Too many requests</p><a href="/">Home</a></body></html>',
    ],
    [
      'has only the latest chapters',
      (pages) => pages[`${LIST}/3`]!.replace(/<ul id="list">.*?<\/ul>/s, ''),
    ],
    ['is the first page again', (pages) => pages[LIST]!],
    [
      'has only chapters of another novel',
      (pages) => pages[`${LIST}/3`]!.replaceAll('/lantern/chapter-', '/harbor/chapter-'),
    ],
  ])('fails instead of returning a short list when page 3 %s', async (_name, page3) => {
    const pages = site({ total: 200, box: 'before' });
    pages[`${LIST}/3`] = page3(pages);
    const translate = (_key: string, options?: object) => JSON.stringify(options);
    await expect(fetchNovelToc(LIST, { fetchPage: serve(pages), translate })).rejects.toMatchObject(
      { code: 'parse_failed', message: '{"page":3}' },
    );
  });

  it('fails when the last page only has the latest box that page 1 lacks', async () => {
    const pages = site({ total: 160, box: 'before' });
    pages[LIST] = pages[LIST]!.replace(/<div class="latest">.*?<\/div>/s, '');
    pages[`${LIST}/4`] = pages[`${LIST}/4`]!.replace(/<ul id="list">.*?<\/ul>/s, '');
    const translate = (_key: string, options?: object) => JSON.stringify(options);
    await expect(fetchNovelToc(LIST, { fetchPage: serve(pages), translate })).rejects.toThrow(
      '{"page":4}',
    );
  });

  it('fails instead of returning a short list when a later page cannot be fetched', async () => {
    const pages = site({ total: 100 });
    delete pages[`${LIST}/3`];
    await expect(fetchNovelToc(LIST, { fetchPage: serve(pages) })).rejects.toThrow(
      `unexpected fetch: ${LIST}/3`,
    );
  });

  it('stops when the user cancels between two pages', async () => {
    const controller = new AbortController();
    const pages = serve(site({ total: 300 }));
    const fetchPage = vi.fn(async (url: string) => {
      if (url === `${LIST}/2`) controller.abort();
      return pages(url);
    });
    const error = await fetchNovelToc(LIST, { fetchPage, signal: controller.signal }).catch(
      (e: unknown) => e,
    );
    expect(isNovelImportCancelled(error)).toBe(true);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('reads the further pages of a signed-in list in the browser session', async () => {
    const pages = site({ total: 100 });
    const fetchPage = vi.fn();
    const renderPage = serve(pages);
    const toc = await fetchNovelToc(LIST, {
      page: { html: pages[LIST]!, finalUrl: LIST },
      fetchPage,
      renderPage,
    });
    expect(numbersOf(toc)).toEqual(upTo(100));
    expect(renderPage.mock.calls.map(([url]) => url)).toEqual([`${LIST}/2`, `${LIST}/3`]);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('stops at the chapter limit', async () => {
    const fetchPage = serve(site({ total: MAX_NOVEL_CHAPTERS + 600, perPage: 500, box: 'before' }));
    const toc = await fetchNovelToc(LIST, { fetchPage });
    expect(numbersOf(toc)).toEqual(upTo(MAX_NOVEL_CHAPTERS));
    expect(fetchPage).toHaveBeenCalledTimes(MAX_NOVEL_CHAPTERS / 500);
  });

  it('counts each chapter once for the limit', async () => {
    const pages: Record<string, string> = {};
    // 40 to a page, the first 10 of them from the page before.
    for (let n = 1; n <= 75; n++) {
      pages[n === 1 ? LIST : `${LIST}/${n}`] =
        `<html><head><title>Lantern</title><meta property="og:title" content="Lantern"/>
<meta property="og:novel:author" content="A. Writer"/></head><body><ul>${upTo(40)
          .map((k) => k + (n - 1) * 30)
          .map((k) => `<li><a href="/novel/lantern/chapter-${k}">Chapter ${k}: Part ${k}</a></li>`)
          .join('')}</ul><a href="${LIST}/${n + 1}">Next</a></body></html>`;
    }
    const toc = await fetchNovelToc(LIST, { fetchPage: serve(pages) });
    expect(numbersOf(toc)).toEqual(upTo(MAX_NOVEL_CHAPTERS));
  });

  it('keeps the first chapters up to the limit, with a latest box in the same element', async () => {
    const pages = site({
      total: 2600,
      perPage: 500,
      box: 'before',
      chapter: (n) => `/chapter/${n}.html`,
    });
    for (const url of Object.keys(pages)) {
      // Two volumes on a page, so the list is the element around them and the box.
      pages[url] = pages[url]!.replace(
        /<li><a href="\/chapter\/[0-9]*[27]51\.html">/,
        '</ul><ul>$&',
      )
        .replace('<div class="latest">', '<main>$&')
        .replace('<div class="pages">', '</main>$&');
    }
    const toc = await fetchNovelToc(LIST, { fetchPage: serve(pages) });
    expect(numbersOf(toc)).toEqual(upTo(MAX_NOVEL_CHAPTERS));
  });

  it.each<[string, string, number, (n: number) => string]>([
    ['the list', LIST, 2, (n) => (n === 1 ? LIST : `${LIST}?page=${n}`)],
    ['page 3', `${LIST}?page=3`, 4, (n) => (n === 1 ? LIST : `${LIST}?page=${n}`)],
    [
      'a list with pages counted from 0',
      LIST,
      2,
      (n) => (n === 1 ? LIST : `${LIST}?page=${n - 1}`),
    ],
    ['a list with offsets', LIST, 2, (n) => (n === 1 ? LIST : `${LIST}?offset=${n * 40 - 40}`)],
  ])('names the page that could not be read, opened at %s', async (_name, url, failing, page) => {
    const pages = site({ total: 200, page });
    pages[page(failing)] = '<html><body></body></html>';
    const translate = (_key: string, options?: object) => JSON.stringify(options);
    await expect(fetchNovelToc(url, { fetchPage: serve(pages), translate })).rejects.toThrow(
      `{"page":${failing}}`,
    );
  });

  it('shows which page could not be read in the reader’s language', async () => {
    const pages = site({ total: 100 });
    pages[`${LIST}/2`] = '<html><body></body></html>';
    const translate = vi.fn(
      (_key: string, options?: Record<string, number | string>) => `Seite ${options?.['page']}`,
    );
    await expect(fetchNovelToc(LIST, { fetchPage: serve(pages), translate })).rejects.toThrow(
      'Seite 2',
    );
    expect(translate.mock.calls[0]![0]).toBe(
      'Could not read page {{page}} of the chapter list. Try again in a moment.',
    );
  });
});
