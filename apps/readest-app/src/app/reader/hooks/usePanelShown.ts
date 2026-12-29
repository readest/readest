import { useCallback, useSyncExternalStore } from 'react';
import type { Renderer } from '@/types/view';
import { panelRenderers } from '../utils/pageOverflow';

/** Whether a comic shows a panel of the page rather than the whole of it (see comicPanels). */
export const usePanelShown = (renderer: Renderer | undefined) =>
  useSyncExternalStore(
    useCallback(
      (onChange) => {
        renderer?.addEventListener('panel-change', onChange);
        return () => renderer?.removeEventListener('panel-change', onChange);
      },
      [renderer],
    ),
    () => !!renderer && panelRenderers.has(renderer),
  );
