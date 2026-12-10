import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { FoliateView } from '@/types/view';

const AnnotationHoverContext = createContext(false);

export const useAnnotationHover = () => useContext(AnnotationHoverContext);

// One tracker per book, shared by its bars. Keep its state below BookCell so
// crossing an annotation does not re-render the viewer or other page chrome.
// Foliate writes the highlight cursor directly to the page's body. Reading
// every loaded body's style during render leaves the bars disabled after a
// cursor change (no React update), or by a page the pointer already left.
export const AnnotationHoverProvider = ({
  view,
  enabled,
  children,
}: {
  view: FoliateView | null;
  enabled: boolean;
  children: ReactNode;
}) => {
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    setHovered(false);
    if (!view || !enabled) return;

    const documents = new Map<Document, () => void>();
    let activeBody: HTMLElement | null = null;
    let lastHovered = false;
    const update = () => {
      const next = activeBody?.style.cursor === 'pointer';
      if (next !== lastHovered) {
        lastHovered = next;
        setHovered(next);
      }
    };
    // Observe only the page under the mouse, including cursor writes made by
    // a renderer listener that runs after ours. Cached pages cannot veto hover.
    const observer = new MutationObserver(update);
    const clear = () => {
      if (!activeBody) return;
      activeBody = null;
      observer.disconnect();
      update();
    };
    const attach = (doc: Document) => {
      if (documents.has(doc)) return;
      const move = () => {
        const body = doc.body;
        if (activeBody === body) return;
        observer.disconnect();
        activeBody = body;
        if (body) observer.observe(body, { attributes: true, attributeFilter: ['style'] });
        update();
      };
      const leave = () => {
        if (activeBody?.ownerDocument === doc) clear();
      };
      doc.addEventListener('mousemove', move);
      doc.addEventListener('mouseleave', leave);
      documents.set(doc, () => {
        doc.removeEventListener('mousemove', move);
        doc.removeEventListener('mouseleave', leave);
        leave();
      });
    };
    const syncDocuments = (prune = true) => {
      const live = new Set<Document>();
      for (const { doc } of view.renderer.getContents()) {
        if (doc) live.add(doc);
      }
      if (prune) {
        for (const [doc, detach] of documents) {
          if (!live.has(doc)) {
            detach();
            documents.delete(doc);
          }
        }
      }
      for (const doc of live) attach(doc);
    };
    // Loads can overlap before getContents exposes either page. Do not prune.
    const onLoad = (event: Event) => attach((event as CustomEvent<{ doc: Document }>).detail.doc);
    // Restore a settled page if relocation pruned its in-flight load.
    const onCreateOverlay = () => syncDocuments(false);
    const onRelocate = () => {
      clear();
      syncDocuments();
    };
    syncDocuments();
    view.addEventListener('load', onLoad);
    view.addEventListener('create-overlay', onCreateOverlay);
    view.addEventListener('relocate', onRelocate);
    // Also recover when an iframe's leave is missed during a window switch.
    window.addEventListener('mousemove', clear);
    window.addEventListener('blur', clear);
    return () => {
      observer.disconnect();
      activeBody = null;
      for (const detach of documents.values()) detach();
      view.removeEventListener('load', onLoad);
      view.removeEventListener('create-overlay', onCreateOverlay);
      view.removeEventListener('relocate', onRelocate);
      window.removeEventListener('mousemove', clear);
      window.removeEventListener('blur', clear);
    };
  }, [view, enabled]);

  return (
    <AnnotationHoverContext.Provider value={enabled && hovered}>
      {children}
    </AnnotationHoverContext.Provider>
  );
};
