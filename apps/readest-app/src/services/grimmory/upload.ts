import { forgetGrimmoryMiss, resolveGrimmoryBook } from './bookMatch';
import type { GrimmoryClient, GrimmoryUpload } from './GrimmoryClient';

type ResolveParams = Parameters<typeof resolveGrimmoryBook>[0];

/** A folder of a library to put a book in. */
export interface GrimmoryUploadTarget {
  libraryId: number;
  pathId: number;
  /** Whether Grimmory looks for new files there by itself. */
  isWatched: boolean;
}

// Grimmory had a small book after 6 seconds; a large one takes longer to read.
const LOOKUP_DELAYS_MS = [5_000, 5_000, 10_000, 20_000, 40_000];

interface UploadParams {
  client: GrimmoryClient;
  store: ResolveParams['store'];
  account: string;
  book: Pick<ResolveParams, 'hash' | 'fileSize' | 'titles'>;
  file: GrimmoryUpload;
  target: GrimmoryUploadTarget;
}

const inFlight = new Map<string, Promise<boolean>>();

/**
 * Upload a book's file, and wait for the book. Grimmory only puts the file in the library's
 * folder: its folder monitoring adds the book seconds later, or else its next scan does.
 * Resolves to whether the book is there by now. The next sync looks for it again if not.
 */
export const uploadBookToGrimmory = (params: UploadParams): Promise<boolean> => {
  const key = `${params.account}|${params.book.hash}|${params.target.pathId}`;
  // A large book takes minutes, and can be asked for again meanwhile.
  const upload = inFlight.get(key) ?? sendAndWait(params).finally(() => inFlight.delete(key));
  inFlight.set(key, upload);
  return upload;
};

const sendAndWait = async ({
  client,
  store,
  account,
  book,
  file,
  target,
}: UploadParams): Promise<boolean> => {
  await client.uploadFile(file, target.libraryId, target.pathId);
  forgetGrimmoryMiss(account, book.hash);
  for (const delay of target.isWatched ? LOOKUP_DELAYS_MS : []) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    const match = await resolveGrimmoryBook({ client, store, account, ...book }).catch((error) => {
      console.warn('[Grimmory] looking for the uploaded book failed', error);
      return null;
    });
    if (match) return true;
    forgetGrimmoryMiss(account, book.hash);
  }
  return false;
};
