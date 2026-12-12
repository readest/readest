/** A configured Audiobookshelf server. Mirrors OPDSCatalog (src/types/opds.ts). */
export interface ABSServer {
  id: string;
  name: string;
  url: string; // origin, no trailing slash, e.g. http://192.168.2.3:13378
  username?: string;
  password?: string;
  /** ABS >= 2.26 short-lived JWT, or the legacy long-lived token on old servers. */
  accessToken?: string;
  /** ABS >= 2.26 only; absent on legacy servers. */
  refreshToken?: string;
  serverVersion?: string;
  /** ABS library ids selected for sync; undefined = all book-type libraries. */
  libraryIds?: string[];
  lastSyncedAt?: number;
  disabled?: boolean;
  /**
   * Accept a self-signed or mismatched TLS certificate from this server on
   * native requests. Unset on servers saved before the option existed, which
   * keep accepting them; see `allowsSelfSignedCert`.
   */
  allowSelfSignedCert?: boolean;
  contentId?: string;
  addedAt?: number;
  deletedAt?: number;
  reincarnation?: string;
  lastSeenCipher?: Record<string, string>;
}

/** Subset of GET /api/libraries response we consume. */
export interface ABSLibrary {
  id: string;
  name: string;
  mediaType: 'book' | 'podcast';
}

export interface ABSTrack {
  index: number;
  startOffset: number; // seconds from book start
  duration: number; // seconds
  contentUrl: string; // server-relative, e.g. /api/items/<id>/file/<ino>
  mimeType: string;
  /** As ffprobe names it, e.g. `aac` or `mp3`. */
  codec?: string;
  /** The audio file's name, e.g. `20686-01.mp3`. */
  title?: string;
  /** The audio file on the server; `size` in bytes. */
  metadata?: { filename?: string; size?: number };
}

export interface ABSChapter {
  id: number;
  start: number; // global seconds
  end: number; // global seconds
  title: string;
}

/** Subset of a podcast episode we consume (ABSLibraryItem['media'].episodes[]). */
export interface ABSEpisode {
  id: string;
  title: string;
  subtitle?: string | null;
  season?: string | null;
  episode?: string | null;
  publishedAt?: number | null; // ms
  duration?: number; // sec
  chapters?: ABSChapter[];
  audioTrack?: ABSTrack;
}

/** Series entry returned in expanded Audiobookshelf book metadata. */
export interface ABSSeries {
  id?: string;
  name: string;
  sequence?: string | null;
}

/** Subset of a library item (list or expanded) we consume. */
export interface ABSLibraryItem {
  id: string;
  mediaType: 'book' | 'podcast';
  updatedAt?: number;
  media: {
    metadata: {
      title?: string | null;
      authorName?: string | null; // book items
      author?: string | null; // podcast items
      language?: string | null;
      narratorName?: string | null; // minified book items
      narrators?: string[]; // expanded book items
      seriesName?: string | null; // minified book items
      series?: ABSSeries[] | ABSSeries | null; // expanded book items
      genres?: string[] | null;
    };
    duration?: number;
    numTracks?: number;
    numAudioFiles?: number;
    /** Episode count, populated on minified podcast items from the library list endpoint. */
    numEpisodes?: number;
    tracks?: ABSTrack[];
    chapters?: ABSChapter[];
    episodes?: ABSEpisode[];
    tags?: string[] | null;
    /** Primary ebook's format, on minified book items from the library list endpoint. */
    ebookFormat?: string | null;
    /** Primary ebook file, present for ebook-backed book items. */
    ebookFile?: {
      ino?: string;
      ebookFormat?: string;
      metadata?: { filename?: string; size?: number };
    };
  };
}

/** Subset of user.mediaProgress entries from GET /api/me. */
export interface ABSMediaProgress {
  libraryItemId: string;
  /** Set for podcast episode progress; null/absent for book-level progress. */
  episodeId?: string | null;
  currentTime: number; // seconds
  duration: number; // seconds
  isFinished: boolean;
  lastUpdate: number; // ms epoch
  /** Overall completion 0..1, what the ABS library UI draws its progress bar from. */
  progress?: number;
  /** Ebook reading position: an EPUB CFI, or a format-specific locator such as a PDF page. */
  ebookLocation?: string | null;
  /** Ebook completion 0..1, tracked separately from the audio `progress`. */
  ebookProgress?: number;
}

/** Subset of POST /api/items/:id/play response. */
export interface ABSPlaybackSession {
  id: string;
  /** Server-side resume position at session open, seconds. */
  currentTime: number;
  audioTracks: ABSTrack[];
}
