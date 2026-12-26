// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  buildOPDSAuthorizeURL,
  getOPDSCatalogAuth,
  isOPDSAuthCallbackUrl,
  parseOPDSAuthCallback,
  parseOPDSAuthDocument,
  readOPDSAuthDocument,
} from '@/app/opds/utils/opdsAuth';

// The document eBooks.com's bookshelf feed answers an anonymous request with
// (gateway.ebooks.com/library/v1/library, 401, fetched 2026-12-17).
const EBOOKS_AUTH_DOC = JSON.stringify({
  id: 'https://library.ebooks.com',
  title: 'My Library',
  authentication: [
    {
      type: 'http://opds-spec.org/auth/oauth/implicit',
      links: [
        {
          href: 'https://auth.ebooks.com/connect/authorize?scope=library%20download&id=https%3A%2F%2Flibrary.ebooks.com',
          rel: 'authenticate',
          type: 'text/html',
        },
      ],
    },
  ],
  description: 'My Library',
  links: [
    {
      href: 'https://www.ebooks.com/ebooks-logo-1x-fs8.png',
      rel: 'logo',
      type: 'image/png',
    },
    { href: 'mailto:support@ebooks.com', rel: 'help' },
  ],
});
const FEED_URL = 'https://gateway.ebooks.com/library/v1/library';

const ebooksDoc = () => parseOPDSAuthDocument(EBOOKS_AUTH_DOC, FEED_URL)!;

const authResponse = (
  body: string,
  status = 401,
  type = 'application/opds-authentication+json',
) => {
  const res = new Response(body, { status, headers: { 'Content-Type': type } });
  Object.defineProperty(res, 'url', { value: FEED_URL });
  return res;
};

describe('parseOPDSAuthDocument', () => {
  it("reads eBooks.com's implicit-grant sign-in", () => {
    expect(ebooksDoc()).toEqual({
      id: 'https://library.ebooks.com',
      title: 'My Library',
      description: 'My Library',
      logo: 'https://www.ebooks.com/ebooks-logo-1x-fs8.png',
      authenticate:
        'https://auth.ebooks.com/connect/authorize?scope=library%20download&id=https%3A%2F%2Flibrary.ebooks.com',
    });
  });

  it('picks the implicit grant among flows Readest has no sign-in for', () => {
    const doc = parseOPDSAuthDocument(
      JSON.stringify({
        id: 'https://readino.com/api/v2/auth',
        title: 'Readino',
        authentication: [
          {
            type: 'authorization_code',
            links: [{ rel: 'authorization', href: '/api/v2/auth/default/start' }],
          },
          {
            type: 'http://opds-spec.org/auth/oauth/implicit',
            links: [
              { rel: 'authenticate', href: '/api/v2/auth/default/start' },
              { rel: 'refresh', href: '/api/v2/auth/refresh' },
            ],
          },
        ],
      }),
      'https://readino.com/api/v2/opds2/my_books',
    );
    expect(doc?.authenticate).toBe('https://readino.com/api/v2/auth/default/start');
  });

  it('is null without an implicit grant to sign in with', () => {
    const basicOnly = JSON.stringify({
      id: 'https://example.com/auth',
      title: 'Library',
      authentication: [{ type: 'http://opds-spec.org/auth/basic' }],
    });
    expect(parseOPDSAuthDocument(basicOnly, FEED_URL)).toBeNull();
    expect(parseOPDSAuthDocument('<feed/>', FEED_URL)).toBeNull();
    expect(parseOPDSAuthDocument('{"title":"no flows"}', FEED_URL)).toBeNull();
  });

  it('refuses a sign-in page that is not a web page', () => {
    const doc = JSON.stringify({
      id: 'x',
      title: 'x',
      authentication: [
        {
          type: 'http://opds-spec.org/auth/oauth/implicit',
          links: [{ rel: 'authenticate', href: 'javascript:alert(1)' }],
        },
      ],
    });
    expect(parseOPDSAuthDocument(doc, FEED_URL)).toBeNull();
  });
});

describe('readOPDSAuthDocument', () => {
  it('reads the document a 401 carries', async () => {
    const doc = await readOPDSAuthDocument(
      authResponse(EBOOKS_AUTH_DOC, 401, 'application/opds-authentication+json; charset=utf-8'),
    );
    expect(doc?.title).toBe('My Library');
  });

  it('ignores other answers', async () => {
    expect(await readOPDSAuthDocument(authResponse(EBOOKS_AUTH_DOC, 403))).toBeNull();
    expect(
      await readOPDSAuthDocument(authResponse(EBOOKS_AUTH_DOC, 401, 'application/json')),
    ).toBeNull();
  });
});

describe('buildOPDSAuthorizeURL', () => {
  it('asks for a token on the shared OPDS client and callback', () => {
    const url = new URL(buildOPDSAuthorizeURL(ebooksDoc(), 'STATE'));
    expect(url.origin + url.pathname).toBe('https://auth.ebooks.com/connect/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      scope: 'library download',
      id: 'https://library.ebooks.com',
      client_id: 'http://opds-spec.org/auth/client',
      response_type: 'token',
      redirect_uri: 'opds://authorize/',
      state: 'STATE',
    });
  });

  it("keeps a client id the catalog's link already names", () => {
    const doc = { ...ebooksDoc(), authenticate: 'https://auth.example/authorize?client_id=mine' };
    const url = new URL(buildOPDSAuthorizeURL(doc, 'STATE'));
    expect(url.searchParams.get('client_id')).toBe('mine');
  });
});

describe('parseOPDSAuthCallback', () => {
  const doc = () => ebooksDoc();

  it('takes the token from the fragment, as OAuth sends it', () => {
    const callback =
      'opds://authorize/#access_token=AT&token_type=Bearer&expires_in=3600&state=STATE';
    expect(parseOPDSAuthCallback(callback, 'STATE', doc())).toBe('AT');
  });

  it('takes the token from the query, as the OPDS spec shows it', () => {
    const callback = `opds://authorize/?id=${encodeURIComponent('https://library.ebooks.com')}&access_token=AT&token_type=bearer&state=STATE`;
    expect(parseOPDSAuthCallback(callback, 'STATE', doc())).toBe('AT');
  });

  it('rejects a callback for another sign-in or another catalog', () => {
    expect(() =>
      parseOPDSAuthCallback('opds://authorize/#access_token=AT&state=OTHER', 'STATE', doc()),
    ).toThrow(/another sign-in/);
    expect(() =>
      parseOPDSAuthCallback(
        'opds://authorize/#access_token=AT&state=STATE&id=https%3A%2F%2Fevil.example',
        'STATE',
        doc(),
      ),
    ).toThrow(/another catalog/);
  });

  it("surfaces the provider's error", () => {
    expect(() =>
      parseOPDSAuthCallback(
        'opds://authorize/#error=access_denied&error_description=Denied&state=STATE',
        'STATE',
        doc(),
      ),
    ).toThrow('Denied');
  });

  it('rejects a callback without a bearer token', () => {
    expect(() => parseOPDSAuthCallback('opds://authorize/#state=STATE', 'STATE', doc())).toThrow(
      /no access token/,
    );
    expect(() =>
      parseOPDSAuthCallback(
        'opds://authorize/#access_token=AT&token_type=mac&state=STATE',
        'STATE',
        doc(),
      ),
    ).toThrow(/token type/);
    expect(() =>
      parseOPDSAuthCallback('opds://elsewhere/#access_token=AT&state=STATE', 'STATE', doc()),
    ).toThrow(/callback/);
  });
});

describe('getOPDSCatalogAuth', () => {
  const catalog = {
    url: FEED_URL,
    username: 'reader',
    password: 'secret',
    customHeaders: { authorization: 'Basic old', 'X-Key': 'k' },
  };

  // Saved Basic credentials would replace the token on the way out.
  it("sends a signed-in catalog's token in place of its saved password", () => {
    expect(
      getOPDSCatalogAuth({ ...catalog, accessToken: 'AT' }, `${FEED_URL}/books/1.epub`),
    ).toEqual({
      username: '',
      password: '',
      customHeaders: { 'X-Key': 'k', Authorization: 'Bearer AT' },
    });
  });

  // A feed can link covers and downloads to any host.
  it('keeps the token to the catalog origin', () => {
    expect(
      getOPDSCatalogAuth(
        { url: FEED_URL, customHeaders: { 'X-Key': 'k' }, accessToken: 'AT' },
        'https://covers.example.net/1.jpg',
      ),
    ).toEqual({ username: '', password: '', customHeaders: { 'X-Key': 'k' } });
  });

  it('leaves a catalog without a sign-in as it was', () => {
    expect(getOPDSCatalogAuth(catalog, 'https://covers.example.net/1.jpg')).toEqual({
      username: 'reader',
      password: 'secret',
      customHeaders: { authorization: 'Basic old', 'X-Key': 'k' },
    });
  });
});

describe('isOPDSAuthCallbackUrl', () => {
  it('matches the opds scheme only', () => {
    expect(isOPDSAuthCallbackUrl('opds://authorize/#access_token=AT')).toBe(true);
    expect(isOPDSAuthCallbackUrl('OPDS://authorize/')).toBe(true);
    expect(isOPDSAuthCallbackUrl('opds-feed://x')).toBe(false);
    expect(isOPDSAuthCallbackUrl('/path/to/opds.epub')).toBe(false);
  });
});
