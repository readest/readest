// The BookOrbit half of read-along narration.
//
// When a matching BookOrbit audiobook has been downloaded for offline playback
// (#8659), its local files are preferred so narration works offline and avoids
// buffering whole tracks in WebView memory. Otherwise, tracks live on the
// server, and BookOrbit's own URL cannot be given to a media element at all
// (`Cross-Origin-Resource-Policy: same-origin`): where the loopback media proxy
// is available the tracks stream through it and seek normally; elsewhere the
// bytes come through the client's native fetch and play from a blob, one track
// at a time.
import {
  loadOfflineNarrationTrack,
  resolveOfflineNarrationTracks,
} from '@/services/audiobook/offlineNarration';
import type { NarrationTrack } from '@/services/tts/mediaOverlay/MultiTrackNarrationClock';
import type { PairedAudiobookBookOrbitSource } from '@/types/book';
import type { AppService } from '@/types/system';
import { createBookOrbitClient } from './createClient';
import { openBookOrbitMediaProxy } from './mediaProxy';
import { findBookOrbitOfflineManifest } from './offline';

export interface BookOrbitNarrationOptions {
  appService?: AppService | null;
  bookHash?: string | null;
}

const TIMELINE_TOLERANCE_SEC = 0.5;

const isTimelineCompatible = (
  offlineTracks: { startOffset: number; duration: number }[],
  sourceTracks: { startOffset: number; duration: number }[],
): boolean => {
  if (offlineTracks.length !== sourceTracks.length) return false;
  return offlineTracks.every((offlineTrack, i) => {
    const sourceTrack = sourceTracks[i]!;
    return (
      Math.abs(offlineTrack.startOffset - sourceTrack.startOffset) <= TIMELINE_TOLERANCE_SEC &&
      Math.abs(offlineTrack.duration - sourceTrack.duration) <= TIMELINE_TOLERANCE_SEC
    );
  });
};

/**
 * The pairing's tracks on the narration timeline. Prefers a locally downloaded
 * offline copy when available; otherwise each `url` is a streamable loopback
 * URL where the proxy is available, or the asset's server-relative path, which
 * {@link loadBookOrbitTrack} is handed back.
 */
export const bookOrbitNarrationTracks = async (
  source: PairedAudiobookBookOrbitSource,
  options?: BookOrbitNarrationOptions,
): Promise<NarrationTrack[]> => {
  const appService = options?.appService;
  if (appService) {
    try {
      const offline = await findBookOrbitOfflineManifest(
        appService,
        source.bookId,
        options?.bookHash,
      );
      if (offline) {
        if (!isTimelineCompatible(offline.manifest.tracks, source.tracks)) {
          console.warn(
            'Offline BookOrbit manifest timeline does not match paired source, falling back to stream',
          );
        } else {
          const localTracks = await resolveOfflineNarrationTracks(
            appService,
            offline.manifest.tracks,
          );
          if (localTracks) return localTracks;
        }
      }
    } catch (error) {
      console.warn(
        'Failed to resolve offline BookOrbit narration tracks, falling back to stream',
        error,
      );
    }
  }

  const client = createBookOrbitClient();
  const streamUrl = client ? await openBookOrbitMediaProxy(client) : null;
  return source.tracks.map((track) => ({
    url: streamUrl?.(track.contentUrl) ?? track.contentUrl,
    startOffset: track.startOffset,
    duration: track.duration,
  }));
};

export const loadBookOrbitTrack = async (
  contentPath: string,
  appService?: AppService | null,
): Promise<Blob> => {
  // Offline local track paths are Books-relative (never start with `/`),
  // whereas BookOrbit server asset paths always start with `/api/...`.
  if (appService && !contentPath.startsWith('/')) {
    return await loadOfflineNarrationTrack(appService, contentPath);
  }
  // Built per track rather than cached: a track lasts tens of minutes, far
  // longer than the 15-minute access token, so a kept client would only have
  // to re-authenticate anyway -- and this one cannot go stale against the
  // settings row.
  const client = createBookOrbitClient();
  if (!client) throw new Error('BookOrbit server not found');
  const res = await client.fetchAsset(contentPath);
  if (!res.ok) throw new Error(`BookOrbit asset fetch failed: ${res.status}`);
  return res.blob();
};
