import type { Renderer } from '@/types/view';

/**
 * The documents of every page a fixed-layout renderer holds, hidden ones too.
 * Paginated, it keeps the spreads beside the one on screen loaded but hidden,
 * and `getContents()` lists only the pages shown. Turning back to one fires no
 * load event, so a restyle has to reach them as well (#8990). An SVG page has
 * no head for the styles to go in, and is left out.
 */
export const getFixedLayoutDocs = (renderer: Renderer): Document[] =>
  Array.from(
    renderer.shadowRoot?.querySelectorAll('iframe') ?? [],
    (frame) => frame.contentDocument,
  ).filter((doc): doc is Document => !!doc?.head);
