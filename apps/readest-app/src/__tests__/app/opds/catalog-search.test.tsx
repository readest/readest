import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { CatalogSearch } from '@/app/opds/components/CatalogSearch';
import { fetchWithAuth } from '@/app/opds/utils/opdsReq';
import type { OPDSCatalog } from '@/types/opds';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isWebAppPlatform: () => false,
}));
vi.mock('@/app/opds/utils/opdsReq', () => ({ fetchWithAuth: vi.fn() }));

const OPDS = 'application/atom+xml;profile=opds-catalog';
const ACQ =
  '<link rel="http://opds-spec.org/acquisition" href="/b.epub" type="application/epub+zip"/>';
const feed = (body: string) =>
  `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/">${body}</feed>`;
const searchable = (href: string) =>
  feed(`<link rel="search" type="application/atom+xml" href="${href}"/>`);
const book = (title: string, links = '') =>
  `<entry><id>${title}</id><title>${title}</title><dc:language>ja</dc:language>${ACQ}${links}</entry>`;

type Reply = { body: string; status?: number; url?: string };
const replies = new Map<string, Reply | Promise<Reply>>();
const requested = () => vi.mocked(fetchWithAuth).mock.calls.map(([url]) => url);

const catalog = (id: string, extra: Partial<OPDSCatalog> = {}): OPDSCatalog => ({
  id,
  name: id.toUpperCase(),
  url: `https://${id}.example/opds`,
  ...extra,
});
/** A catalog whose search for "yotsuba" answers with `results`. */
const serve = (id: string, results: Reply | Promise<Reply>) => {
  replies.set(`https://${id}.example/opds`, { body: searchable('/search?q={searchTerms}') });
  replies.set(`https://${id}.example/search?q=yotsuba`, results);
};

const onOpen = vi.fn();
const renderSearch = (catalogs: OPDSCatalog[]) => {
  const view = render(<CatalogSearch catalogs={catalogs} onOpen={onOpen} />);
  const details = view.container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  return view;
};
const submit = async (term = 'yotsuba') => {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: term } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  });
};
const choose = (...names: string[]) => {
  for (const name of names) fireEvent.click(screen.getByRole('checkbox', { name }));
};
const section = (name: string) =>
  within(screen.getByRole('heading', { name }).closest('section') as HTMLElement);

beforeEach(() => {
  replies.clear();
  onOpen.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(fetchWithAuth).mockReset();
  vi.mocked(fetchWithAuth).mockImplementation(async (url) => {
    const {
      body,
      status = 200,
      url: finalURL = url,
    } = (await replies.get(url)) ?? {
      body: '',
      status: 404,
    };
    const res = new Response(body, { status });
    Object.defineProperty(res, 'url', { value: finalURL });
    return res;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CatalogSearch (#9251)', () => {
  test('asks only the chosen catalogs, and one that fails leaves the others usable', async () => {
    serve('a', { body: feed(book('Yotsuba 1')) });
    serve('b', { body: '', status: 503 });
    serve('c', { body: feed(book('Never asked')) });
    renderSearch([catalog('a'), catalog('b'), catalog('c')]);
    choose('A', 'B');
    await submit();

    expect(await section('A').findByRole('button', { name: /Yotsuba 1/ })).toBeTruthy();
    expect(await section('B').findByText('Search unavailable')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'C' })).toBeNull();
    expect(requested().filter((url) => url.includes('c.example'))).toEqual([]);
  });

  test('shows each catalog as it answers, and a changed query drops a late answer', async () => {
    let answer!: (reply: Reply) => void;
    serve('a', { body: feed(book('Yotsuba 1')) });
    serve('slow', new Promise<Reply>((resolve) => (answer = resolve)));
    renderSearch([catalog('a'), catalog('slow')]);
    choose('A', 'SLOW');
    await submit();
    expect(await section('A').findByRole('button', { name: /Yotsuba 1/ })).toBeTruthy();
    expect(section('SLOW').getByText('Searching...')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'other' } });
    await act(async () => answer({ body: feed(book('Late answer')) }));
    expect(screen.queryByRole('heading', { name: 'SLOW' })).toBeNull();
    expect(screen.queryByText(/Late answer/)).toBeNull();
  });

  // foliate-js parses an Atom link's rel to a list; OPDS 2.0 JSON may send a string.
  test.each([
    ['a series feed', `<link rel="subsection" type="${OPDS}" href="/series/1"/>`, '/series/1'],
    [
      'a series feed listed after a web page',
      `<link rel="alternate" type="text/html" href="/web/1"/><link rel="subsection" type="${OPDS}" href="/series/1"/>`,
      '/series/1',
    ],
    [
      'its full entry',
      '<link rel="alternate" type="application/atom+xml;type=entry;profile=opds-catalog" href="/entry/1"/>',
      '/entry/1',
    ],
    [
      'only a web page',
      '<link rel="alternate" type="text/html" href="/web/1"/>',
      '/search?q=yotsuba',
    ],
    ['no link', '', '/search?q=yotsuba'],
  ])('opens a result with %s', async (_name, links, path) => {
    serve('a', { body: feed(book('Yotsuba 1', links)) });
    renderSearch([catalog('a')]);
    choose('A');
    await submit();
    fireEvent.click(await screen.findByRole('button', { name: /Yotsuba 1/ }));
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a', url: `https://a.example${path}` }),
    );
  });

  test('searches a catalog that moved to another address, without its saved credentials', async () => {
    const secret = { username: 'u', password: 'p', customHeaders: { 'X-Key': 'k' } };
    replies.set('https://a.example/opds', {
      body: searchable('https://www.a.example/search?q={searchTerms}'),
      url: 'https://www.a.example/opds',
    });
    replies.set('https://www.a.example/search?q=yotsuba', { body: feed(book('Yotsuba 1')) });
    renderSearch([catalog('a', secret)]);
    choose('A');
    await submit();

    expect(await screen.findByRole('button', { name: /Yotsuba 1/ })).toBeTruthy();
    const sent = vi.mocked(fetchWithAuth).mock.calls.map((c) => [c[0], c[1], c[2], c[5]]);
    expect(sent).toEqual([
      ['https://a.example/opds', 'u', 'p', { 'X-Key': 'k' }],
      ['https://www.a.example/search?q=yotsuba', '', '', {}],
    ]);
  });

  test('an answer of 404 means no results, as in the catalog browser', async () => {
    serve('a', { body: '', status: 404 });
    renderSearch([catalog('a')]);
    choose('A');
    await submit();
    expect(await screen.findByText('No results found')).toBeTruthy();
  });

  test('offers the full list in the catalog when it has more pages', async () => {
    const next = `<link rel="next" type="${OPDS}" href="/search?q=yotsuba&amp;page=2"/>`;
    serve('a', { body: feed(next + book('Yotsuba 1')) });
    serve('b', { body: feed(book('Yotsuba 2')) });
    renderSearch([catalog('a'), catalog('b')]);
    choose('A', 'B');
    await submit();

    fireEvent.click(await section('A').findByRole('button', { name: 'View All' }));
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a', url: 'https://a.example/search?q=yotsuba' }),
    );
    expect(await section('B').findByRole('button', { name: /Yotsuba 2/ })).toBeTruthy();
    expect(section('B').queryByRole('button', { name: 'View All' })).toBeNull();
  });

  // The catalog browser sends a saved catalog's password to any link opened in it.
  test('opens a result on another server without the saved catalog', async () => {
    const link = (href: string) => `<link rel="subsection" type="${OPDS}" href="${href}"/>`;
    serve('a', {
      body: feed(
        book('Yotsuba 1', link('https://other.example/series/1')) +
          book('Yotsuba 2', link('/series/2')),
      ),
    });
    renderSearch([catalog('a')]);
    choose('A');
    await submit();

    fireEvent.click(await section('A').findByRole('button', { name: /Yotsuba 1/ }));
    expect(onOpen).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: '', url: 'https://other.example/series/1' }),
    );
    fireEvent.click(section('A').getByRole('button', { name: /Yotsuba 2/ }));
    expect(onOpen).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'a', url: 'https://a.example/series/2' }),
    );
  });

  test('drops the results of a catalog edited to another server', async () => {
    serve('a', { body: feed(book('Yotsuba 1')) });
    const { rerender } = renderSearch([catalog('a')]);
    choose('A');
    await submit();
    expect(await screen.findByRole('button', { name: /Yotsuba 1/ })).toBeTruthy();

    // Opening an old result would send the new server's password to the old one.
    rerender(
      <CatalogSearch
        catalogs={[catalog('a', { url: 'https://new.example/opds', password: 'new' })]}
        onOpen={onOpen}
      />,
    );
    expect(screen.queryByRole('button', { name: /Yotsuba 1/ })).toBeNull();
  });
});
