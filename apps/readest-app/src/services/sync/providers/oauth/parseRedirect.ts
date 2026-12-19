/**
 * Parse the OAuth redirect a provider sends back after the consent screen and pull
 * out the authorization `code`, with redirect-target and CSRF protection.
 *
 * The authorization-code flow returns its result as query parameters on a
 * custom-scheme deep link
 * (`com.googleusercontent.apps.<id>:/oauthredirect?code=...&state=...`). Every
 * platform funnels that URL through this single pure helper — no network, no
 * platform APIs — so the security-critical checks live in exactly one place.
 *
 * The PKCE `state` value minted in `pkce.ts`'s `buildAuthUrl` is echoed back here
 * unchanged; comparing it to the value we generated is the CSRF guard that proves
 * this redirect answers *our* authorization request and was not injected by an
 * attacker.
 *
 * Adapted from ratatabananana-bit/Readest-google-drive-mod-patcher (AGPL-3.0),
 * used with the author's explicit permission.
 */

/** Redirect query-parameter names OAuth providers return. */
const REDIRECT_PARAM = {
  code: 'code',
  state: 'state',
  error: 'error',
} as const;

/** The authorization `code` extracted from a successful redirect. */
export interface RedirectResult {
  /** Short-lived authorization code to exchange for tokens at the token endpoint. */
  code: string;
}

/**
 * Extract the authorization `code` from an OAuth redirect URL, verifying the URL
 * targets our exact redirect URI and that the returned `state` matches the one
 * we sent.
 *
 * @param redirectUrl - the full redirect URL captured from the deep-link intent.
 * @param expectedState - the `state` we generated for this authorization attempt
 *   (see `buildAuthUrl`); the redirect's `state` must equal it.
 * @param expectedRedirectUri - the exact redirect URI we requested; the
 *   redirect's scheme, authority, and path must match it. A missing path and
 *   root path are equivalent because providers may canonicalize the former to
 *   `/` when returning a custom-scheme callback.
 * @returns the authorization `code` on success.
 * @throws if the URL is not our redirect target, the provider reported an error,
 *   the `state` fails the CSRF check, or no `code` is present — each with a
 *   message naming which check failed.
 */
const normalizeRootPath = (pathname: string) => (pathname === '/' ? '' : pathname);

/**
 * Host and root-normalized path of `url`. URL parsers before Chromium 130 (still
 * shipped by older Android System WebViews) treat a non-special scheme like
 * `readest-onedrive://auth/` as an opaque path: `host` is empty and the
 * authority stays in `pathname` (`//auth/`). Under that parser (`opaque`), split
 * it back out so both parser generations compare the same authority and path.
 */
const routingTarget = (url: URL, opaque: boolean) => {
  let host = url.host;
  let pathname = url.pathname;
  if (opaque && !host && pathname.startsWith('//')) {
    const rest = pathname.slice(2);
    const slash = rest.indexOf('/');
    host = slash === -1 ? rest : rest.slice(0, slash);
    pathname = slash === -1 ? '' : rest.slice(slash);
  }
  return { host, pathname: normalizeRootPath(pathname) };
};

/**
 * Whether `redirectUrl` goes to `expectedRedirectUri`: same scheme, authority
 * and path. Microsoft may return `scheme://host/` for a registered
 * `scheme://host`, so only that empty-path/root-path distinction is normalized.
 */
export const isRedirectTarget = (redirectUrl: string, expectedRedirectUri: string): boolean => {
  let url: URL;
  try {
    url = new URL(redirectUrl);
  } catch {
    return false;
  }
  const expected = new URL(expectedRedirectUri);
  // Only the older parser leaves an authority-style redirect URI hostless. A
  // current parser reads `scheme:////auth` as hostless too; that must not match.
  const opaque = !expected.host && expected.pathname.startsWith('//');
  const target = routingTarget(url, opaque);
  const expectedTarget = routingTarget(expected, opaque);
  return (
    url.protocol === expected.protocol &&
    url.username === expected.username &&
    url.password === expected.password &&
    target.host === expectedTarget.host &&
    target.pathname === expectedTarget.pathname
  );
};

export const parseRedirect = (
  redirectUrl: string,
  expectedState: string,
  expectedRedirectUri: string,
): RedirectResult => {
  const url = new URL(redirectUrl);
  const expected = new URL(expectedRedirectUri);

  const describeTarget = (target: URL) =>
    `${target.protocol}${target.host ? `//${target.host}` : ''}${target.pathname}`;

  // Target guard: compare every routing component before reading parameters.
  if (!isRedirectTarget(redirectUrl, expectedRedirectUri)) {
    throw new Error(
      `OAuth redirect target mismatch: expected "${describeTarget(expected)}", ` +
        `got "${describeTarget(url)}"`,
    );
  }

  const params = url.searchParams;

  // Error-first: when the user denies consent (or Google aborts), the redirect
  // carries an `error` param and no `code`. Surfacing the provider's reason is
  // the most actionable signal, so it must win over the CSRF/missing-code checks.
  const error = params.get(REDIRECT_PARAM.error);
  if (error) {
    throw new Error(`OAuth redirect returned an error: ${error}`);
  }

  // CSRF guard: the redirect must echo back the exact `state` we generated for
  // this attempt; a mismatch means it does not answer our request.
  const state = params.get(REDIRECT_PARAM.state);
  if (state !== expectedState) {
    throw new Error(
      `OAuth redirect state mismatch (CSRF guard): expected "${expectedState}", got "${state}"`,
    );
  }

  // A redirect with no `code` is unusable — there is nothing to exchange for
  // tokens — so fail loudly instead of returning an empty code.
  const code = params.get(REDIRECT_PARAM.code);
  if (!code) {
    throw new Error('OAuth redirect is missing the authorization code');
  }

  return { code };
};
