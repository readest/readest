import type { ViewSettings } from '@/types/book';

/**
 * The `scroll-gap` attribute (px) a fixed-layout renderer should use for the
 * current Webtoon Mode state. `0` = seamless webtoon strip; `4` = the default
 * inter-page gap. The renderer maps this to the `--scroll-page-gap` CSS var.
 */
export const getScrollGapAttr = (webtoonMode: boolean): string => (webtoonMode ? '0' : '4');

// Scope both preferences to the vertical strip, including changes via shortcuts.
export function applyComicStrip(renderer: HTMLElement, strip: ViewSettings['comicStrip']) {
  const root = renderer.shadowRoot;
  if (!root) return;
  const current = root.querySelector('#comic-strip');
  if (!strip?.snap && !strip?.narrow) {
    current?.remove();
    return;
  }
  const sheet = current ?? document.createElement('style');
  sheet.id = 'comic-strip';
  const vertical = ':host([flow="scrolled"]:not([scroll-direction="horizontal"]))';
  sheet.textContent = `
    ${vertical} {
      ${strip.narrow ? 'max-width: 720px; margin-inline: auto;' : ''}
      ${strip.snap ? 'scroll-snap-type: var(--comic-scroll-snap, y mandatory);' : ''}
    }
    ${vertical} .scroll-page {
      ${strip.snap ? 'scroll-snap-align: start; scroll-snap-stop: always;' : ''}
    }`;
  if (!sheet.parentNode) root.append(sheet);
}
