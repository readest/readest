import { useEffect, useRef } from 'react';
import { markXRayNames } from '@/app/reader/utils/xrayNames';
import { getBookXRay, isXRayAvailable, useXRayStore } from '@/services/xray/xrayService';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import type { FoliateView } from '@/types/view';

/**
 * Underlines the names the X-Ray knows up to the current page in the sections
 * on screen, when switched on (#8015). They are marked again for a new
 * section, so a name met further on is not shown early, and for a new X-Ray.
 */
export const useXRayNames = (
  bookKey: string,
  view: FoliateView | null | undefined,
  sectionHref: string | undefined,
) => {
  const enabled = useCustomDictionaryStore((s) => s.settings.xrayInline) === true;
  const revision = useXRayStore((s) => s.revision);
  // Off, the page is left alone unless names were underlined to clear.
  const shown = useRef(false);
  useEffect(() => {
    if (!view || (!enabled && !shown.current)) return;
    shown.current = enabled;
    let names: string[] = [];
    let live = true;
    const onLoad = (event: Event) => {
      const doc = (event as CustomEvent<{ doc?: Document }>).detail?.doc;
      if (doc) markXRayNames(doc, names);
    };
    view.addEventListener('load', onLoad);
    void (enabled && isXRayAvailable() ? getBookXRay(bookKey) : Promise.resolve(null)).then(
      (xray) => {
        if (!live) return;
        names = xray?.entities.flatMap(({ name, aliases }) => [name, ...aliases]) ?? [];
        for (const { doc } of view.renderer.getContents()) {
          if (doc) markXRayNames(doc, names);
        }
      },
    );
    return () => {
      live = false;
      view.removeEventListener('load', onLoad);
    };
  }, [bookKey, view, sectionHref, enabled, revision]);
};
