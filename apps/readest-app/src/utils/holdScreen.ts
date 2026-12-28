declare global {
  interface Window {
    /** Readest Lite keeps what the screen shows until this is called with false, or for 10 s. */
    __blitzHoldScreen?: (hold: boolean) => void;
  }
}

/**
 * A book opens in pieces: an empty page, the sidebar, a spinner, the text, the
 * page number. On an e-ink screen each is a refresh, so Readest Lite can keep
 * the library on it until the book's first page is there (#9815). Everywhere
 * else these do nothing.
 */
export const holdScreen = () => window.__blitzHoldScreen?.(true);

/** Shows the page again, once what was just set is drawn. */
export const releaseScreen = () =>
  requestAnimationFrame(() => setTimeout(() => window.__blitzHoldScreen?.(false)));
