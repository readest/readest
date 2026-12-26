import { useEffect, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { resolveNoteImageSrc } from '@/services/noteImages';
import { NoteImageAttachment } from '@/types/book';

/**
 * Resolve a note's attachments to display URLs for the current render.
 * Local files resolve first (works offline); a missing file falls back to
 * the attachment's `remoteUrl` (M3), and an image with neither resolves to
 * nothing — the caller renders placeholder text instead (see
 * app/reader/utils/noteMarkdown.ts).
 *
 * Web `blob:` URLs created during resolution are revoked when the
 * attachments change or the component unmounts; Tauri asset URLs are not
 * `blob:` URLs and are left alone.
 */
export function useNoteImageSrcs(
  attachments?: readonly NoteImageAttachment[],
): Record<string, string> {
  const { appService } = useEnv();
  const [srcs, setSrcs] = useState<Record<string, string>>({});
  const lastSrcsRef = useRef<Record<string, string>>({});
  // A stable key for the effect: the attachments array itself is rebuilt on
  // most renders, but its contents change rarely.
  const key =
    attachments?.map((a) => `${a.id}:${a.contentId}:${a.remoteUrl ?? ''}`).join(',') ?? '';

  // Only publish a resolution when it actually changed: `appService` is a
  // fresh object per render in some test mocks, so an unconditional setState
  // here would re-render forever.
  const publish = (next: Record<string, string>) => {
    const prev = lastSrcsRef.current;
    const prevKeys = Object.keys(prev);
    const nextKeys = Object.keys(next);
    const changed =
      prevKeys.length !== nextKeys.length || nextKeys.some((id) => prev[id] !== next[id]);
    if (!changed) return;
    lastSrcsRef.current = next;
    setSrcs(next);
  };

  useEffect(() => {
    if (!appService || !attachments?.length) {
      publish({});
      return;
    }
    let cancelled = false;
    const createdBlobUrls: string[] = [];
    void (async () => {
      const entries = await Promise.all(
        attachments.map(async (attachment) => {
          const src = await resolveNoteImageSrc(appService, attachment);
          if (src?.startsWith('blob:')) createdBlobUrls.push(src);
          return [attachment.id, src] as const;
        }),
      );
      if (cancelled) {
        createdBlobUrls.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      const next: Record<string, string> = {};
      for (const [id, src] of entries) {
        if (src !== null) next[id] = src;
      }
      publish(next);
    })();
    return () => {
      cancelled = true;
      createdBlobUrls.forEach((url) => URL.revokeObjectURL(url));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService, key]);

  return srcs;
}
