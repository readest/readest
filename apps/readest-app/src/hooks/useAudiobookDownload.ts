import { useEffect, useState } from 'react';
import type { AudiobookController } from '@/services/audiobook/AudiobookController';
import { useTranslation } from '@/hooks/useTranslation';

/**
 * What to say while an audiobook track that can't be streamed is downloaded
 * before it plays (#9474), or null.
 */
export const useAudiobookDownload = (controller: AudiobookController | null): string | null => {
  const _ = useTranslation();
  const [percent, setPercent] = useState(controller?.downloadPercent ?? null);
  useEffect(() => {
    const update = () => setPercent(controller?.downloadPercent ?? null);
    update();
    controller?.addEventListener('tts-download-progress', update);
    return () => controller?.removeEventListener('tts-download-progress', update);
  }, [controller]);
  if (percent === null) return null;
  return percent < 0 ? _('Downloading…') : _('Downloading… {{percent}}%', { percent });
};
