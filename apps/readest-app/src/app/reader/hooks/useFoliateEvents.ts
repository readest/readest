import { useEffect } from 'react';
import { FoliateView } from '@/types/view';

type FoliateEventHandler = {
  onLoad?: (event: Event) => void;
  onStabilized?: (event: Event) => void;
  onRelocate?: (event: Event) => void;
  onPreview?: (event: Event) => void;
  onLinkClick?: (event: Event) => void;
  onRendererRelocate?: (event: Event) => void;
  onRendererCreateOverlayer?: (event: Event) => void;
  onCreateOverlay?: (event: Event) => void;
  onDrawAnnotation?: (event: Event) => void;
  onShowAnnotation?: (event: Event) => void;
  onNavigateStart?: (event: Event) => void;
  onNavigateEnd?: (event: Event) => void;
};

export const useFoliateEvents = (view: FoliateView | null, handlers?: FoliateEventHandler) => {
  const onLoad = handlers?.onLoad;
  const onStabilized = handlers?.onStabilized;
  const onRelocate = handlers?.onRelocate;
  const onPreview = handlers?.onPreview;
  const onLinkClick = handlers?.onLinkClick;
  const onRendererRelocate = handlers?.onRendererRelocate;
  const onRendererCreateOverlayer = handlers?.onRendererCreateOverlayer;
  const onCreateOverlay = handlers?.onCreateOverlay;
  const onDrawAnnotation = handlers?.onDrawAnnotation;
  const onShowAnnotation = handlers?.onShowAnnotation;
  const onNavigateStart = handlers?.onNavigateStart;
  const onNavigateEnd = handlers?.onNavigateEnd;

  useEffect(() => {
    if (!view) return;
    if (onLoad) view.addEventListener('load', onLoad);
    if (onStabilized) view.renderer.addEventListener('stabilized', onStabilized);
    if (onRelocate) view.addEventListener('relocate', onRelocate);
    if (onPreview) view.addEventListener('preview', onPreview);
    if (onLinkClick) view.addEventListener('link', onLinkClick);
    if (onRendererRelocate) view.renderer.addEventListener('relocate', onRendererRelocate);
    if (onRendererCreateOverlayer) {
      view.renderer.addEventListener('create-overlayer', onRendererCreateOverlayer);
    }
    if (onCreateOverlay) view.addEventListener('create-overlay', onCreateOverlay);
    if (onDrawAnnotation) view.addEventListener('draw-annotation', onDrawAnnotation);
    if (onShowAnnotation) view.addEventListener('show-annotation', onShowAnnotation);
    if (onNavigateStart) view.addEventListener('navigate-start', onNavigateStart);
    if (onNavigateEnd) view.addEventListener('navigate-end', onNavigateEnd);

    return () => {
      if (onLoad) view.removeEventListener('load', onLoad);
      if (onStabilized) view.renderer.removeEventListener('stabilized', onStabilized);
      if (onRelocate) view.removeEventListener('relocate', onRelocate);
      if (onPreview) view.removeEventListener('preview', onPreview);
      if (onLinkClick) view.removeEventListener('link', onLinkClick);
      if (onRendererRelocate) view.renderer.removeEventListener('relocate', onRendererRelocate);
      if (onRendererCreateOverlayer) {
        view.renderer.removeEventListener('create-overlayer', onRendererCreateOverlayer);
      }
      if (onCreateOverlay) view.removeEventListener('create-overlay', onCreateOverlay);
      if (onDrawAnnotation) view.removeEventListener('draw-annotation', onDrawAnnotation);
      if (onShowAnnotation) view.removeEventListener('show-annotation', onShowAnnotation);
      if (onNavigateStart) view.removeEventListener('navigate-start', onNavigateStart);
      if (onNavigateEnd) view.removeEventListener('navigate-end', onNavigateEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
};
