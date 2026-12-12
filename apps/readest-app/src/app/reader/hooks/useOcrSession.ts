import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { OcrSession } from '@/app/reader/services/ocr/ocrSession';
import type { BookDoc } from '@/libs/document';
import type { OcrPage } from '@/services/plugins/ocr';
import type { OcrEngineProgress } from '@/app/reader/services/ocr/ocrPluginEngine';
import { getOcrTextLanguage, getTesseractLanguages } from '@/plugins/ocr/tesseractLanguages';

interface UseOcrSessionOptions {
  enabled: boolean;
  language?: string | readonly string[];
  mangaFallback?: boolean;
  mangaMode?: boolean;
  renderPdfPage?: BookDoc['getPageThumbnail'];
  getDocuments?: () => readonly { doc?: Document; index?: number }[];
  onProgress?: (progress: OcrEngineProgress) => void;
  onError?: (error: unknown, pageIndex: number) => void;
  onPageRecognized?: (page: OcrPage) => void;
}

export const useOcrSession = ({
  enabled,
  language,
  mangaFallback = false,
  mangaMode = false,
  renderPdfPage,
  getDocuments,
  onProgress,
  onError,
  onPageRecognized,
}: UseOcrSessionOptions): ((doc: Document, pageIndex: number) => Promise<OcrPage | null>) => {
  const sessionRef = useRef<OcrSession | null>(null);
  const enabledRef = useRef(enabled);
  // Text recognition loads the first time it's turned on, and keeps its pages after.
  const [needed, setNeeded] = useState(enabled);
  if (enabled && !needed) setNeeded(true);
  const onProgressRef = useRef(onProgress);
  const onErrorRef = useRef(onError);
  const onPageRecognizedRef = useRef(onPageRecognized);
  const documentsRef = useRef(new Map<number, Document>());
  const getDocumentsRef = useRef(getDocuments);
  enabledRef.current = enabled;
  getDocumentsRef.current = getDocuments;
  onProgressRef.current = onProgress;
  onErrorRef.current = onError;
  onPageRecognizedRef.current = onPageRecognized;

  const rememberDocument = useCallback((doc: Document, pageIndex: number) => {
    if (documentsRef.current.get(pageIndex) === doc) return;
    documentsRef.current.set(pageIndex, doc);
    doc.defaultView?.addEventListener(
      'pagehide',
      () => {
        if (documentsRef.current.get(pageIndex) === doc) {
          documentsRef.current.delete(pageIndex);
        }
      },
      { once: true },
    );
  }, []);

  const processKnownDocuments = useCallback(
    (session: OcrSession) => {
      const currentPageIndexes = new Set<number>();
      let current = true;
      for (const { doc, index } of getDocumentsRef.current?.() ?? []) {
        if (!doc || typeof index !== 'number') continue;
        rememberDocument(doc, index);
        currentPageIndexes.add(index);
        if (current) {
          void session.processDocument(doc, index, { priority: true });
          current = false;
        } else {
          void session.processDocument(doc, index);
        }
      }
      for (const [pageIndex, doc] of documentsRef.current) {
        if (currentPageIndexes.has(pageIndex)) continue;
        void session.processDocument(doc, pageIndex);
      }
    },
    [rememberDocument],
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
    const isActive = () => !closed && enabledRef.current;
    // Only the page being read reports its progress and its text.
    const isCurrent = (pageIndex: number) =>
      isActive() && (!getDocumentsRef.current || getDocumentsRef.current()[0]?.index === pageIndex);
    void Promise.all([
      import('@/app/reader/services/ocr/ocrSession'),
      import('@/app/reader/services/ocr/ocrPluginEngine'),
    ])
      .then(([{ OcrSession }, { OcrPluginEngine }]) => {
        if (closed) return;
        session = new OcrSession({
          renderPdfPage,
          createEngine: () =>
            new OcrPluginEngine({
              languages,
              mangaMode,
              textLanguage,
              onProgress: (progress) => {
                if (isCurrent(progress.pageIndex)) onProgressRef.current?.(progress);
              },
            }),
          onError: (error, pageIndex) => {
            if (isActive()) onErrorRef.current?.(error, pageIndex);
          },
          onPageRecognized: (page) => {
            if (isCurrent(page.pageIndex)) onPageRecognizedRef.current?.(page);
          },
        });
        sessionRef.current = session;
        processKnownDocuments(session);
        void session.setEnabled(enabledRef.current);
      })
      .catch((error: unknown) => {
        if (isActive()) onErrorRef.current?.(error, -1);
      });

    return () => {
      closed = true;
      sessionRef.current = null;
      void session?.terminate();
    };
  }, [languages, mangaMode, needed, processKnownDocuments, renderPdfPage, textLanguage]);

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
      const priority = getDocumentsRef.current?.()[0]?.index === pageIndex;
      const session = sessionRef.current;
      if (!session) return Promise.resolve(null);
      const result = session.processDocument(doc, pageIndex, { priority });
      if (priority) processKnownDocuments(session);
      return result;
    },
    [rememberDocument, processKnownDocuments],
  );
};
