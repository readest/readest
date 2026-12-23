import type { Book } from '@/types/book';
import { parseSeriesPosition, seriesLabel } from '@/utils/book';
import { markedComicChapter } from '@/utils/comicFilename';

export class ProgressReset extends Error {}
export class AniListUnavailable extends Error {}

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
  if (response.status >= 500 || response.status === 408) throw new AniListUnavailable();
  if (!response.ok) throw Error();
  const { data, errors } = await response.json();
  if (errors?.length || !data) throw Error();
  return data as Data;
}

export async function lookup(
  token: string,
  media: number,
  signal: AbortSignal,
  previous?: Link,
): Promise<Link> {
  const { Viewer, Media } = await request(
    token,
    `query ($media: Int!) {
    Viewer { id }
    Media(id: $media, type: MANGA) { title { userPreferred } mediaListEntry { id progress status } }
  }`,
    { media },
    signal,
  );
  const item = Media?.mediaListEntry;
  if (
    !item ||
    item.status !== 'CURRENT' ||
    !Number.isSafeInteger(item.progress) ||
    item.progress < 0
  )
    throw Error();
  if (previous) {
    if (previous.viewer !== Viewer.id || previous.entry !== item.id || previous.media !== media)
      throw Error();
    if (item.progress < previous.progress) throw new ProgressReset();
  }
  return {
    viewer: Viewer.id,
    entry: item.id,
    media,
    title: Media.title.userPreferred,
    progress: item.progress,
    auto: previous?.auto ?? false,
  };
}

// Finish the unambiguous run first. Crossing an extra or counting an unmarked
// file takes a separate confirmation, even with automatic updates enabled.
export function finishedThrough(books: Book[], after: number) {
  const chapters = new Map<number, Book | null>();
  const extras = new Map<number, string[]>();
  for (const book of books) {
    if (book.deletedAt) continue;
    const label = seriesLabel(book);
    const n = parseSeriesPosition(label);
    if (n === undefined || n < after) continue;
    if (!/^0*[1-9]\d*$/.test(String(label))) {
      const before = Math.floor(n);
      const names = extras.get(before);
      if (names) names.push(book.title);
      else extras.set(before, [book.title]);
    } else {
      chapters.set(n, chapters.has(n) ? null : book);
    }
  }
  let target = after;
  for (;;) {
    const next = chapters.get(target + 1);
    if (next?.readingStatus !== 'finished') break;
    const marked = markedComicChapter(next.originalFilename ?? '');
    const unknown = Number(marked) === target + 1 ? undefined : next.originalFilename || next.title;
    const skip = extras.get(target);
    if (unknown !== undefined || skip) {
      if (target > after) break;
      return { target: target + 1, unknown, skip };
    }
    target++;
  }
  return { target };
}

export async function report(token: string, link: Link, progress: number, signal: AbortSignal) {
  const latest = await lookup(token, link.media, signal, link);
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
