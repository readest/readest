import { useEffect } from 'react';
import { BUILTIN_PROVIDER_IDS } from '@/services/dictionaries/types';
import { endQuoteVisit, syncBookXRay, updateXRay } from '@/services/xray/xrayService';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useReaderStore } from '@/store/readerStore';
import { hasTool } from '@/utils/annotationToolbar';

const SETTLE_MS = 3000;

/**
 * Takes in what other devices read into the X-Ray when the book opens, then
 * reads on into it as the reader does, once a page has been stayed on.
 */
export const useXRayAutoUpdate = (bookKey: string, location: string | undefined) => {
  const enabled = useCustomDictionaryStore((s) => s.settings.xrayAutoUpdate ?? false);
  const isDictionary = useCustomDictionaryStore(
    (s) => !!s.settings.providerEnabled[BUILTIN_PROVIDER_IDS.xray],
  );
  const isTool = useReaderStore((s) => hasTool(s.getViewSettings(bookKey), 'xray'));
  // Again when X-Ray comes on, as it does once the settings of a reader just
  // opened load.
  useEffect(() => {
    void syncBookXRay(bookKey);
  }, [bookKey, enabled, isDictionary, isTool]);
  useEffect(() => {
    if (location) endQuoteVisit(bookKey, location);
  }, [bookKey, location]);
  useEffect(() => {
    if (!enabled || !location) return;
    const timer = setTimeout(() => void updateXRay(bookKey, { wholeBatches: true }), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [enabled, bookKey, location]);
};
