import { useEffect, useState } from 'react';
import { getDisplayXRay } from '@/services/xray/shelves';
import { useXRaySpoilerFree, useXRayStore } from '@/services/xray/xrayService';
import type { XRay } from '@/services/xray/snapshot';
import { useBookProgressValue } from '@/store/readerProgressStore';
import { useXRayShelfBooks } from './useXRayShelfBooks';

/** The displayed X-Ray: undefined while loading, null before it is read. */
export const useBookXRay = (bookKey: string): XRay | null | undefined => {
  const location = useBookProgressValue(bookKey, (progress) => progress.location);
  const revision = useXRayStore((s) => s.revision);
  const spoilerFree = useXRaySpoilerFree(bookKey);
  const peers = useXRayShelfBooks(bookKey, !spoilerFree);
  const [xray, setXRay] = useState<XRay | null>();

  useEffect(() => {
    let stale = false;
    void getDisplayXRay(bookKey, peers)
      .catch((err) => {
        console.warn('Failed to load the X-Ray', err);
        return null;
      })
      .then((data) => {
        if (!stale) setXRay(data);
      });
    return () => {
      stale = true;
    };
  }, [bookKey, location, revision, spoilerFree, peers]);

  return xray;
};
