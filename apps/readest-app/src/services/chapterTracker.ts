import type { Book } from '@/types/book';
import { seriesLabel } from '@/utils/book';

export type Link = {
  viewer: number;
  entry: number;
  media: number;
  title: string;
  progress: number;
  auto: boolean;
};
type Data = {
  Viewer: { id: number };
  Media: {
    title: { userPreferred: string };
    mediaListEntry: { id: number; progress: number; status: string };
  };
  SaveMediaListEntry: { id: number; progress: number };
};

async function request(
  token: string,
  query: string,
  variables: Record<string, number>,
  signal: AbortSignal,
) {
  const response = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    signal,
    redirect: 'error',
    credentials: 'omit',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw Error();
  const { data, errors } = await response.json();
  if (errors?.length || !data) throw Error();
  return data as Data;
}

export async function lookup(token: string, media: number, signal: AbortSignal): Promise<Link> {
  const { Viewer, Media } = await request(
    token,
    `query ($media: Int!) {
    Viewer { id }
    Media(id: $media, type: MANGA) { title { userPreferred } mediaListEntry { id progress status } }
  }`,
    { media },
    signal,
  );
  const item = Media.mediaListEntry;
  if (!item || item.status !== 'CURRENT' || !Number.isSafeInteger(item.progress)) throw Error();
  return {
    viewer: Viewer.id,
    entry: item.id,
    media,
    title: Media.title.userPreferred,
    progress: item.progress,
    auto: false,
  };
}

// Stop at a gap, a repeated number or an unread chapter. Extras need a manual choice.
export function finishedThrough(books: Book[], after: number) {
  const chapters = new Map<number, boolean>();
  for (const book of books) {
    if (book.deletedAt) continue;
    const label = String(seriesLabel(book));
    if (!/^0*[1-9]\d*$/.test(label)) continue;
    const n = Number(label);
    chapters.set(n, !chapters.has(n) && book.readingStatus === 'finished');
  }
  while (chapters.get(after + 1)) after++;
  return after;
}

export async function report(token: string, link: Link, progress: number, signal: AbortSignal) {
  const latest = await lookup(token, link.media, signal);
  if (
    latest.viewer !== link.viewer ||
    latest.entry !== link.entry ||
    latest.progress < link.progress
  )
    throw Error();
  if (latest.progress >= progress) return latest.progress;
  const { SaveMediaListEntry: result } = await request(
    token,
    'mutation ($id:Int!, $progress:Int!) { SaveMediaListEntry(id:$id,progress:$progress) { id progress } }',
    { id: link.entry, progress },
    signal,
  );
  if (result.id !== link.entry || result.progress !== progress) throw Error();
  return result.progress;
}
