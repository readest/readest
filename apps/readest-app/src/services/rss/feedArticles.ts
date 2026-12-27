import { md5 } from '@/utils/md5';
import { SYNC_BOOK_ARTICLES_DIR } from '@/services/sync/file/layout';
import type { BookDataKind } from '@/services/sync/bookData/engine';
import type { AppService } from '@/types/system';

// A feed's articles are kept, and sync with Book Data, in batches: one
// `<md5>.json` under `<book>/articles/` per refresh that found new ones. A
// batch never changes, so every device ends up with the same set, and with it
// the same articles and text whenever each of them last read the feed (#9348).

export interface FeedArticle {
  id: string;
  title: string;
  author?: string;
  link: string;
  publishedAt?: string;
  html: string;
}

/** When a device first got the article: 0 for one an earlier version kept. */
export type CapturedArticle = FeedArticle & { capturedAt: number };

interface ArticleBatch {
  capturedAt: number;
  articles: FeedArticle[];
}

export type FeedFiles = Pick<
  AppService,
  'exists' | 'readFile' | 'writeFile' | 'deleteFile' | 'readDirectory'
>;

const BATCH = /^[0-9a-f]{32}\.json$/;

const dirOf = (feedHash: string) => `${feedHash}/${SYNC_BOOK_ARTICLES_DIR}`;

const parseBatch = (body: string): ArticleBatch | null => {
  try {
    const batch = JSON.parse(body) as ArticleBatch;
    const valid =
      typeof batch.capturedAt === 'number' &&
      batch.articles.every((article) =>
        [article.id, article.title, article.link, article.html].every((v) => typeof v === 'string'),
      );
    return valid ? batch : null;
  } catch {
    return null;
  }
};

const listBatches = async (files: FeedFiles, feedHash: string): Promise<string[]> =>
  (await files.readDirectory(dirOf(feedHash), 'Books').catch(() => []))
    .map(({ path }) => path)
    .filter((name) => BATCH.test(name));

/**
 * Every article in the feed's batches, by id. Two devices can each capture an
 * article before they sync, and its publisher can edit it in between: the
 * earliest capture is the one every device shows.
 */
export const loadArticles = async (
  files: FeedFiles,
  feedHash: string,
): Promise<Map<string, CapturedArticle>> => {
  const names = (await listBatches(files, feedHash)).sort();
  const batches = await Promise.all(
    names.map(async (name) => {
      const path = `${dirOf(feedHash)}/${name}`;
      return parseBatch((await files.readFile(path, 'Books', 'text').catch(() => '')) as string);
    }),
  );
  const articles = new Map<string, CapturedArticle>();
  for (const { capturedAt, articles: batch } of batches
    .filter((batch) => batch !== null)
    .sort((a, b) => a.capturedAt - b.capturedAt)) {
    for (const article of batch) {
      if (!articles.has(article.id)) articles.set(article.id, { ...article, capturedAt });
    }
  }
  return articles;
};

export const saveArticles = async (
  files: FeedFiles,
  feedHash: string,
  articles: FeedArticle[],
  capturedAt = Date.now(),
) => {
  const body = JSON.stringify({ capturedAt, articles } satisfies ArticleBatch);
  const path = `${dirOf(feedHash)}/${md5(body)}.json`;
  await files.writeFile(path, 'Books', body, { atomic: true });
};

export const feedArticlesKind = (files: FeedFiles, feedHash: string): BookDataKind => ({
  id: SYNC_BOOK_ARTICLES_DIR,
  listLocal: () => listBatches(files, feedHash),
  filesOf: (unit) => [unit],
  contentTypeOf: () => 'application/json',
  readLocal: async (unit) =>
    (await files.readFile(`${dirOf(feedHash)}/${unit}`, 'Books', 'binary')) as ArrayBuffer,
  unitOf: (file) => (BATCH.test(file) ? file : null),
  hasLocal: (unit) => files.exists(`${dirOf(feedHash)}/${unit}`, 'Books'),
  async importUnit(unit, read) {
    const bytes = await read(unit);
    const body = bytes && new TextDecoder().decode(bytes);
    if (!body || !parseBatch(body)) return false;
    // Cut off halfway, it would never be fetched again. Only text can be atomic.
    await files.writeFile(`${dirOf(feedHash)}/${unit}`, 'Books', body, { atomic: true });
    return true;
  },
});
