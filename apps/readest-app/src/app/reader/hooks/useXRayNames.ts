import { useEffect, useRef } from 'react';
import { getDisplayXRay } from '@/services/xray/shelves';
import { markXRayNames } from '@/app/reader/utils/xrayNames';
import { isXRayAvailable, useXRaySpoilerFree, useXRayStore } from '@/services/xray/xrayService';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import type { FoliateView } from '@/types/view';
import { useXRayShelfBooks } from './useXRayShelfBooks';

/**
 * Underlines the names the X-Ray knows up to the page at `location` in the
 * sections on screen, when switched on (#8015). They are marked again when a
 * turn or a new X-Ray changes the names, and when `contentEpoch` says Word
 * Lens or a translation rewrote the text.
 */
export const useXRayNames = (
  bookKey: string,
  view: FoliateView | null | undefined,
  location: string | undefined,
  contentEpoch: number,
) => {
  const enabled = useCustomDictionaryStore((s) => s.settings.xrayInline) === true;
  const revision = useXRayStore((s) => s.revision);
  const spoilerFree = useXRaySpoilerFree(bookKey);
  const peers = useXRayShelfBooks(bookKey, enabled && !spoilerFree);
  // The names underlined, null when none are, and what they were marked for.
  const names = useRef<string[] | null>(null);
  const marked = useRef<{ view?: FoliateView; key: string }>({ key: '' });
  useEffect(() => {
    // Off, the page is left alone unless names were underlined to clear.
    if (!view || (!enabled && !names.current)) return;
    let live = true;
    const onLoad = (event: Event) => {
      const doc = (event as CustomEvent<{ doc?: Document }>).detail?.doc;
      if (doc && names.current) markXRayNames(doc, names.current);
    };
    view.addEventListener('load', onLoad);
    void (
      enabled && isXRayAvailable() ? getDisplayXRay(bookKey, peers) : Promise.resolve(null)
    ).then((xray) => {
      const next = xray?.entities.flatMap(({ name, aliases }) => [name, ...aliases]) ?? [];
      const key = `${contentEpoch}\n${next.join('\n')}`;
      // Most turns reach no new name.
      if (!live || (marked.current.view === view && marked.current.key === key)) return;
      marked.current = { view, key };
      names.current = next.length ? next : null;
      for (const { doc } of view.renderer.getContents()) {
        if (doc) markXRayNames(doc, next);
      }
    });
    return () => {
      live = false;
      view.removeEventListener('load', onLoad);
    };
  }, [bookKey, view, location, contentEpoch, enabled, revision, spoilerFree, peers]);
};
