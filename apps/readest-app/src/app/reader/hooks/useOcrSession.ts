import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { OcrPageCache, OcrSession } from '@/app/reader/services/ocr/ocrSession';
import type { BookDoc } from '@/libs/document';
import type { OcrPage } from '@/services/plugins/ocr';
import type { OcrEngineProgress } from '@/app/reader/services/ocr/ocrPluginEngine';
import { getOcrTextLanguage, getTesseractLanguages } from '@/plugins/ocr/tesseractLanguages';

interface UseOcrSessionOptions {
  comicPages?: OcrPageCache;
  enabled: boolean;
  language?: string | readonly string[];
  mangaFallback?: boolean;
  mangaMode?: boolean;
  pageCount?: number;
  renderPdfPage?: BookDoc['getPageThumbnail'];
  getDocuments?: () => readonly { doc?: Document; index?: number }[];
  onProgress?: (progress: OcrEngineProgress) => void;
  onError?: (error: unknown, pageIndex: number) => void;
  onPageRecognized?: (page: OcrPage) => void;
}

type ProcessDocument = (doc: Document, pageIndex: number) => Promise<OcrPage | null>;

export const useOcrSession = (options: UseOcrSessionOptions): ProcessDocument => {
  const {
    comicPages,
    enabled,
    language,
    mangaFallback = false,
    mangaMode = false,
    renderPdfPage,
  } = options;
  const latest = useRef(options);
  latest.current = options;
  const sessionRef = useRef<OcrSession | null>(null);
  const documentsRef = useRef(new Map<number, Document>());
  const reading = useRef<{ index?: number; next?: number }>({});
  // Load recognition on first use, then keep the page cache across toggles.
  const [needed, setNeeded] = useState(enabled);
  if (enabled && !needed) setNeeded(true);

  const rememberDocument = useCallback((doc: Document, pageIndex: number) => {
    if (documentsRef.current.get(pageIndex) === doc) return;
    documentsRef.current.set(pageIndex, doc);
    // A preloaded PDF frame gets no visible-page event until the turn. Wait for
    // its text layer to finish so a selectable page never starts recognition.
    const layer = latest.current.enabled && doc.querySelector('.textLayer');
    let ready: MutationObserver | undefined;
    if (layer && !layer.querySelector('.endOfContent')) {
      ready = new MutationObserver(() => {
        if (!layer.querySelector('.endOfContent')) return;
        ready?.disconnect();
        if (documentsRef.current.get(pageIndex) === doc && reading.current.next === pageIndex) {
          void sessionRef.current?.processDocument(doc, pageIndex);
        }
      });
      ready.observe(layer, { childList: true });
    }
    doc.defaultView?.addEventListener(
      'pagehide',
      () => {
        ready?.disconnect();
        if (documentsRef.current.get(pageIndex) === doc) {
          documentsRef.current.delete(pageIndex);
        }
      },
      { once: true },
    );
  }, []);

  const processKnownDocuments = useCallback(
    (session: OcrSession, current = latest.current.getDocuments?.() ?? []) => {
      for (const { doc, index } of current) {
        if (doc && typeof index === 'number') rememberDocument(doc, index);
      }
      const first = current.find(({ doc, index }) => doc && typeof index === 'number');
      const index = first?.index;
      // At the beginning only one direction is possible. A jump gives no direction.
      if (index !== undefined && index !== reading.current.index) {
        const step = index - (reading.current.index ?? -1);
        reading.current = { index, next: Math.abs(step) === 1 ? index + step : undefined };
      }
      const active =
        first?.doc && index !== undefined
          ? session.processDocument(first.doc, index, { priority: true })
          : Promise.resolve(null);
      for (const [index, doc] of documentsRef.current) {
        if (index === first?.index) continue;
        if (!renderPdfPage || index === reading.current.next || current.some((v) => v.doc === doc))
          void session.processDocument(doc, index);
      }
      return active;
    },
    [rememberDocument, renderPdfPage],
  );

  const languages = useMemo(
    () => getTesseractLanguages(language, { mangaFallback }),
    [language, mangaFallback],
  );
  const textLanguage = useMemo(
    () => getOcrTextLanguage(language, { mangaFallback }),
    [language, mangaFallback],
  );

  useEffect(() => {
    if (!needed) return;
    let session: OcrSession | null = null;
    let closed = false;
    const isActive = () => !closed && latest.current.enabled;
    // Only the page being read reports its progress and its text.
    const isCurrent = (pageIndex: number) =>
      isActive() &&
      (!latest.current.getDocuments || latest.current.getDocuments()[0]?.index === pageIndex);
    void Promise.all([
      import('@/app/reader/services/ocr/ocrSession'),
      import('@/app/reader/services/ocr/ocrPluginEngine'),
    ])
      .then(([{ OcrSession }, { OcrPluginEngine }]) => {
        if (closed) return;
        session = new OcrSession({
          comicPages,
          pageCount: latest.current.pageCount,
          renderPdfPage,
          createEngine: () =>
            new OcrPluginEngine({
              languages,
              mangaMode,
              textLanguage,
              onProgress: (progress) => {
                if (isCurrent(progress.pageIndex)) latest.current.onProgress?.(progress);
              },
            }),
          onError: (error, pageIndex) => {
            if (isActive()) latest.current.onError?.(error, pageIndex);
          },
          onPageRecognized: (page) => {
            if (isCurrent(page.pageIndex)) latest.current.onPageRecognized?.(page);
          },
        });
        sessionRef.current = session;
        processKnownDocuments(session);
        void session.setEnabled(latest.current.enabled);
      })
      .catch((error: unknown) => {
        if (isActive()) latest.current.onError?.(error, -1);
      });

    return () => {
      closed = true;
      sessionRef.current = null;
      void session?.terminate();
    };
  }, [
    comicPages,
    languages,
    mangaMode,
    needed,
    processKnownDocuments,
    renderPdfPage,
    textLanguage,
  ]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;
    if (enabled) processKnownDocuments(session);
    void session.setEnabled(enabled);
  }, [enabled, processKnownDocuments]);

  useEffect(
    () => () => {
      documentsRef.current.clear();
    },
    [],
  );

  return useCallback(
    (doc: Document, pageIndex: number) => {
      rememberDocument(doc, pageIndex);
      const session = sessionRef.current;
      if (!session) return Promise.resolve(null);
      const current = latest.current.getDocuments?.();
      if (current?.[0]?.doc === doc && current[0].index === pageIndex)
        return processKnownDocuments(session, current);
      if (
        renderPdfPage &&
        pageIndex !== reading.current.next &&
        !current?.some((v) => v.doc === doc)
      )
        return Promise.resolve(null);
      return session.processDocument(doc, pageIndex);
    },
    [rememberDocument, processKnownDocuments, renderPdfPage],
  );
};
