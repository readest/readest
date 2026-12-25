import { getAPIBaseUrl } from '@/services/environment';
import { stubTranslation as _ } from '@/utils/misc';

// AniList answers CORS for any origin, so every platform calls it directly:
// nothing of the reader's AniList account passes through Readest's servers.
const ENDPOINT = 'https://graphql.anilist.co';
const AVAILABILITY_TTL_MS = 60 * 60 * 1000;

/** AniList refused the token; the reader has to sign in again. */
export class AniListAuthError extends Error {}

/** AniList has no such manga (any more). The connection itself is fine. */
export class AniListNotFoundError extends Error {}

export interface AniListManga {
  id: number;
  title: string;
  /** Author and year, to tell manga of the same name apart. */
  details: string;
  coverUrl: string | null;
}

let availability: { enabled: boolean; checkedAt: number } | undefined;

/**
 * Throws while Readest's server has AniList support turned off (`/api/anilist`),
 * which is how it can be stopped in versions people already installed. A server
 * that can't be reached changes nothing.
 */
export const assertAniListAvailable = async () => {
  if (!availability || Date.now() - availability.checkedAt > AVAILABILITY_TTL_MS) {
    const enabled = await fetch(`${getAPIBaseUrl()}/anilist`)
      .then((res) => res.json())
      .then((status: { enabled?: boolean }) => status.enabled !== false)
      .catch(() => availability?.enabled ?? true);
    availability = { enabled, checkedAt: Date.now() };
  }
  if (!availability.enabled) throw new Error(_('AniList support is turned off for now.'));
};

export class AniListClient {
  constructor(private accessToken: string) {}

  private async request<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    await assertAniListAvailable();
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await res.json().catch(() => null)) as {
      data?: T;
      errors?: { message: string }[];
    } | null;
    const message = body?.errors?.[0]?.message;
    // An expired or revoked token answers 400 "Invalid token".
    if (res.status === 401 || message === 'Invalid token') {
      throw new AniListAuthError(_('Sign-in expired'));
    }
    if (res.status === 404) {
      throw new AniListNotFoundError(_('This manga is no longer on AniList.'));
    }
    if (res.status === 429) throw new Error(_('AniList is busy. Try again in a minute.'));
    if (!res.ok || !body?.data) throw new Error(message ?? `HTTP ${res.status}`);
    return body.data;
  }

  /** The name of the account the token belongs to. */
  async getUsername(): Promise<string> {
    const { Viewer } = await this.request<{ Viewer: { name: string } }>('{ Viewer { name } }');
    return Viewer.name;
  }

  /** Comics by any of their names. Adult ones only if the account shows them on AniList. */
  async searchManga(text: string): Promise<AniListManga[]> {
    const { Viewer, Page } = await this.request<{
      Viewer: { options: { displayAdultContent: boolean | null } };
      Page: {
        media: {
          id: number;
          isAdult: boolean;
          title: { userPreferred: string };
          startDate: { year: number | null };
          coverImage: { medium: string | null };
          staff: { nodes: { name: { userPreferred: string } }[] };
        }[];
      };
    }>(
      `query ($text: String) {
        Viewer { options { displayAdultContent } }
        Page(perPage: 20) {
          media(search: $text, type: MANGA, format_not: NOVEL) {
            id
            isAdult
            title { userPreferred }
            startDate { year }
            coverImage { medium }
            staff(perPage: 1, sort: RELEVANCE) { nodes { name { userPreferred } } }
          }
        }
      }`,
      { text },
    );
    return Page.media
      .filter(({ isAdult }) => !isAdult || Viewer.options.displayAdultContent)
      .map(({ id, title, startDate, coverImage, staff }) => ({
        id,
        title: title.userPreferred,
        details: [staff.nodes[0]?.name.userPreferred, startDate.year].filter(Boolean).join(' · '),
        coverUrl: coverImage.medium,
      }));
  }

  /**
   * Moves the reader's list on to `chapter` and resolves with the chapter it is
   * at. It never goes back, and a manga marked completed is left alone: reading
   * it again finishes no new chapter. The last chapter completes the manga, which
   * AniList leaves to its apps; how many there are is known once it has ended.
   */
  async advanceTo(
    mediaId: number,
    chapter: number,
  ): Promise<{ progress: number; updated: boolean }> {
    const { Media } = await this.request<{
      Media: {
        chapters: number | null;
        mediaListEntry: { progress: number; status: string } | null;
      };
    }>(
      `query ($mediaId: Int) {
        Media(id: $mediaId, type: MANGA) { chapters mediaListEntry { progress status } }
      }`,
      { mediaId },
    );
    const entry = Media.mediaListEntry;
    if (entry && (entry.progress >= chapter || entry.status === 'COMPLETED')) {
      return { progress: entry.progress, updated: false };
    }
    const status = Media.chapters && chapter >= Media.chapters ? 'COMPLETED' : 'CURRENT';
    const { SaveMediaListEntry } = await this.request<{ SaveMediaListEntry: { progress: number } }>(
      `mutation ($mediaId: Int, $chapter: Int, $status: MediaListStatus) {
        SaveMediaListEntry(mediaId: $mediaId, progress: $chapter, status: $status) { progress }
      }`,
      { mediaId, chapter, status: entry?.status === 'REPEATING' ? 'REPEATING' : status },
    );
    return { progress: SaveMediaListEntry.progress, updated: true };
  }
}
