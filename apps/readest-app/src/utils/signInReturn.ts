// Google, Apple and the other social sign-ins leave the page and come back at
// /auth/callback, which then opens the library. An AI app's request to read the
// library (/authorize) must be picked up again instead. It is kept in a cookie,
// since middleware.ts has to know of it too.

export const SIGN_IN_RETURN_COOKIE = 'sign_in_return';
const ATTRIBUTES = 'path=/auth/callback; samesite=lax';

/** Call as a social sign-in starts. One that isn't for an AI app clears what an earlier one left. */
export const rememberSignInReturn = (path: string | null) => {
  if (!path?.startsWith('/authorize?')) {
    forgetSignInReturn();
    return;
  }
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is too new for the browsers we support
  document.cookie = `${SIGN_IN_RETURN_COOKIE}=${encodeURIComponent(path)}; ${ATTRIBUTES}; max-age=900`;
};

export const forgetSignInReturn = () => {
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is too new for the browsers we support
  document.cookie = `${SIGN_IN_RETURN_COOKIE}=; ${ATTRIBUTES}; max-age=0`;
};

/** The page a social sign-in goes back to, read at /auth/callback. */
export const readSignInReturn = () => {
  const value = document.cookie.match(new RegExp(`(?:^|; )${SIGN_IN_RETURN_COOKIE}=([^;]*)`))?.[1];
  const path = value && decodeURIComponent(value);
  // Another readest.com site could set the cookie too.
  return path?.startsWith('/authorize?') ? path : null;
};
