import { getOPDSWebRequestOptions } from '@/app/opds/utils/opdsReq';
import { downloadFile } from '@/libs/storage';
import { isWebAppPlatform } from '@/services/environment';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getDir, getLocalBookFilename } from '@/utils/book';
import { webDownload, type ProgressHandler } from '@/utils/transfer';
import { resolveOpdsArchiveSource } from './archiveHistory';
import { canStreamOpdsArchive, createOpdsArchiveFetcher } from './archiveStream';
import { resolveOpdsAudioAuth, trackAllowsSelfSignedCert, trackHeaders } from './audioStream';
import { downloadOpdsWebFile } from './download';

export async function canRestoreOpdsArchive(book: Book): Promise<boolean> {
  try {
    const source = await resolveOpdsArchiveSource(book);
    if (!source || !canStreamOpdsArchive(source.url)) return false;
    const fetchArchive = createOpdsArchiveFetcher({
      url: source.url,
      catalogId: source.catalog.id,
    });
    const response = await fetchArchive(source.url, { headers: { Range: 'bytes=0-0' } });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

export async function downloadOpdsArchiveForOffline(
  app: AppService,
  book: Book,
  onProgress: ProgressHandler,
  signal: AbortSignal,
): Promise<string> {
  const source = await resolveOpdsArchiveSource(book, signal);
  signal.throwIfAborted();
  if (!source || !canStreamOpdsArchive(source.url)) throw new Error('OPDS archive is unavailable');

  const { url, catalog } = source;
  const auth = await resolveOpdsAudioAuth(catalog.id, url);
  const headers = trackHeaders(url, auth);
  const destination = getLocalBookFilename(book);
  await app.createDir(getDir(book), 'Books', true);
  signal.throwIfAborted();

  if (isWebAppPlatform()) {
    const policy = { ...getOPDSWebRequestOptions(url), signal };
    const temporary = await downloadOpdsWebFile(url, { headers, request: policy, onProgress });
    try {
      const file =
        temporary?.file ??
        new File([(await webDownload(url, onProgress, headers, policy)).blob], 'archive.cbz');
      signal.throwIfAborted();
      await app.writeFile(destination, 'Books', file);
    } finally {
      await temporary?.release();
    }
  } else {
    await downloadFile({
      appService: app,
      dst: await app.resolveFilePath(destination, 'Books'),
      cfp: '',
      url,
      headers,
      singleThreaded: true,
      skipSslVerification: trackAllowsSelfSignedCert(url, auth),
      onProgress,
    });
  }
  return destination;
}
