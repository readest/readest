/**
 * Authentication for OPDS 1.0 (https://drafts.opds.io/authentication-for-opds-1.0).
 *
 * A catalog that needs a sign-in answers 401 with an Authentication Document.
 * Readest signs in with its OAuth implicit grant (#8711): the catalog's sign-in
 * page opens in the browser, which hands an access token back on the callback
 * every OPDS client shares, and the token goes out as a Bearer header.
 */
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { isRedirectTarget } from '@/services/sync/providers/oauth/parseRedirect';
import type { OPDSCatalog } from '@/types/opds';

export const OPDS_AUTH_DOCUMENT_TYPE = 'application/opds-authentication+json';
const OAUTH_IMPLICIT = 'http://opds-spec.org/auth/oauth/implicit';
/** The client id and callback the spec gives every OPDS client (§3.4.2). */
const OPDS_CLIENT_ID = 'http://opds-spec.org/auth/client';
export const OPDS_AUTH_CALLBACK = 'opds://authorize/';

export interface OPDSAuthDocument {
  id: string;
  title: string;
  description?: string;
  logo?: string;
  /** The implicit grant's sign-in page. */
  authenticate: string;
}

const findHref = (links: unknown, rel: string, baseURL: string): string | undefined => {
  if (!Array.isArray(links)) return undefined;
  for (const link of links) {
    if (!link || typeof link.href !== 'string') continue;
    if (Array.isArray(link.rel) ? !link.rel.includes(rel) : link.rel !== rel) continue;
    try {
      return new URL(link.href, baseURL).toString();
    } catch {
      return undefined;
    }
  }
  return undefined;
};

/** The Authentication Document, when it offers a sign-in Readest supports. */
export const parseOPDSAuthDocument = (text: string, baseURL: string): OPDSAuthDocument | null => {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object') return null;
  const { id, title, description, links, authentication } = doc as Record<string, unknown>;
  if (!Array.isArray(authentication)) return null;
  const implicit = authentication.find((flow) => flow?.type === OAUTH_IMPLICIT);
  const authenticate = findHref(implicit?.links, 'authenticate', baseURL);
  // It opens in the browser, so only a web page will do.
  if (!authenticate || !/^https?:/.test(authenticate)) return null;
  return {
    id: typeof id === 'string' ? id : '',
    title: typeof title === 'string' ? title : '',
    description: typeof description === 'string' ? description : undefined,
    logo: findHref(links, 'logo', baseURL),
    authenticate,
  };
};

/** The Authentication Document a 401 carries, if any. */
export const readOPDSAuthDocument = async (res: Response): Promise<OPDSAuthDocument | null> => {
  const type = res.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (res.status !== 401 || type !== OPDS_AUTH_DOCUMENT_TYPE) return null;
  return parseOPDSAuthDocument(await res.text(), res.url);
};

export const buildOPDSAuthorizeURL = (doc: OPDSAuthDocument, state: string): string => {
  const url = new URL(doc.authenticate);
  // A catalog that registered Readest under its own id names it in the link.
  if (!url.searchParams.has('client_id')) url.searchParams.set('client_id', OPDS_CLIENT_ID);
  url.searchParams.set('response_type', 'token');
  url.searchParams.set('redirect_uri', OPDS_AUTH_CALLBACK);
  url.searchParams.set('state', state);
  return url.toString();
};

/** The access token in the callback, once it is known to answer this sign-in. */
export const parseOPDSAuthCallback = (
  callback: string,
  state: string,
  doc: OPDSAuthDocument,
): string => {
  if (!isRedirectTarget(callback, OPDS_AUTH_CALLBACK)) {
    throw new Error('Not an OPDS sign-in callback');
  }
  // The spec's example answers in the query, OAuth's implicit grant in the fragment.
  const url = new URL(callback);
  const params = new URLSearchParams(url.search);
  new URLSearchParams(url.hash.slice(1)).forEach((value, key) => params.set(key, value));
  const error = params.get('error');
  if (error) throw new Error(params.get('error_description') || error);
  if (params.get('state') !== state) throw new Error('The callback answers another sign-in');
  const id = params.get('id');
  if (id && doc.id && id !== doc.id) throw new Error('The callback answers another catalog');
  const tokenType = params.get('token_type');
  if (tokenType && tokenType.toLowerCase() !== 'bearer') {
    throw new Error(`Unsupported token type: ${tokenType}`);
  }
  const token = params.get('access_token');
  if (!token) throw new Error('The sign-in returned no access token');
  return token;
};

/** Readest registers the `opds` scheme only for the sign-in callback. */
export const isOPDSAuthCallbackUrl = (url: string): boolean =>
  url.toLowerCase().startsWith('opds:');

export const isSameOrigin = (a: string, b: string): boolean => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

export type OPDSCatalogAuth = Pick<
  OPDSCatalog,
  'url' | 'username' | 'password' | 'customHeaders' | 'accessToken'
>;

/**
 * What a request to `url` carries for a catalog. A signed-in catalog sends its
 * token instead of its saved username and password, and only to its own
 * origin: a feed can link covers and downloads to any host.
 */
export const getOPDSCatalogAuth = (catalog: OPDSCatalogAuth | undefined, url: string) => {
  const customHeaders = normalizeCustomHeaders(catalog?.customHeaders);
  if (!catalog?.accessToken) {
    return { username: catalog?.username ?? '', password: catalog?.password ?? '', customHeaders };
  }
  if (!isSameOrigin(catalog.url, url)) return { username: '', password: '', customHeaders };
  const others = Object.entries(customHeaders).filter(
    ([key]) => key.toLowerCase() !== 'authorization',
  );
  return {
    username: '',
    password: '',
    customHeaders: {
      ...Object.fromEntries(others),
      Authorization: `Bearer ${catalog.accessToken}`,
    },
  };
};
