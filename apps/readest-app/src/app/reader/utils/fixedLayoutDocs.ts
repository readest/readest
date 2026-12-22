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

export const previewOriginalContrast = (renderer: Renderer) => {
  const preview = (doc: Document) =>
    doc.documentElement.style.setProperty('--comic-contrast', '100%');
  const onLoad = (event: Event) => preview((event as CustomEvent<{ doc: Document }>).detail.doc);
  renderer.addEventListener('load', onLoad);
  getFixedLayoutDocs(renderer).forEach(preview);
  return () => {
    renderer.removeEventListener('load', onLoad);
    for (const doc of getFixedLayoutDocs(renderer))
      doc.documentElement.style.removeProperty('--comic-contrast');
  };
};
