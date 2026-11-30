import { open, rename } from '@tauri-apps/plugin-fs';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { DocumentLoader } from '@/libs/document';
import { getOPDSDirectFetchOptions, prepareOPDSDownload } from '@/app/opds/utils/opdsReq';
import { uniqueId } from '@/utils/misc';
import { getDir, getLocalBookFilename } from '@/utils/book';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { getPathFilename } from '@/utils/path';
import { allowsSelfSignedCertAt } from '@/utils/tls';
import type { ClosableFile } from '@/utils/file';
import type { ProgressHandler, ProgressPayload } from '@/utils/transfer';
import { resolveOpdsArchiveSource } from './archiveHistory';
import { createOPDSArchiveTransport } from './archiveTransport';
import { downloadOPDSFile } from './download';

async function verifyComic(file: File): Promise<void> {
  const { book, format } = await new DocumentLoader(file).open();
  try {
    if (format !== 'CBZ' || !book.sections.length)
      throw new Error('OPDS acquisition is not a comic');
  } finally {
    await book.destroy?.();
  }
}

async function writeNativeArchive(
  response: Response,
  dst: string,
  onProgress: ProgressHandler | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (response.status !== 200 || response.headers.has('Content-Range') || !response.body) {
    await response.body?.cancel();
    throw new Error('OPDS server did not return the full archive');
  }
  const total = Number(response.headers.get('Content-Length')) || 0;
  const reader = response.body.getReader();
  const start = performance.now();
  let transferred = 0;
  try {
    const file = await open(dst, { create: true, truncate: true, write: true });
    try {
      while (true) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        let offset = 0;
        while (offset < value.byteLength) {
          const written = await file.write(value.subarray(offset));
          if (written <= 0) throw new Error('Could not write the offline archive');
          offset += written;
        }
        transferred += value.byteLength;
        onProgress?.({
          progress: transferred,
          total,
          transferSpeed: transferred / Math.max(0.001, (performance.now() - start) / 1000),
        });
      }
      if (total && transferred !== total) throw new Error('Incomplete OPDS archive');
    } finally {
      await file.close();
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function writeArchiveForOffline(
  appService: AppService,
  book: Book,
  onProgress: ProgressHandler | undefined,
  signal: AbortSignal,
  redownload: boolean,
): Promise<void> {
  const path = getLocalBookFilename(book);
  if (!redownload && (await appService.exists(path, 'Books'))) return;
  const source = await resolveOpdsArchiveSource(book, signal);
  if (!source) throw new Error('OPDS catalog unavailable');
  const { url, catalog } = source;
  const ownOrigin = new URL(url).origin === new URL(catalog.url).origin;
  const credentials = ownOrigin
    ? {
        username: catalog.username,
        password: catalog.password,
        customHeaders: normalizeCustomHeaders(catalog.customHeaders),
      }
    : {};
  const allowSelfSignedCert = allowsSelfSignedCertAt(catalog, url);
  signal.throwIfAborted();
  await appService.createDir(getDir(book), 'Books', true);

  if (appService.appPlatform === 'web') {
    const direct = getOPDSDirectFetchOptions(url, credentials.customHeaders);
    const request = direct
      ? null
      : await prepareOPDSDownload(url, credentials, allowSelfSignedCert);
    const fetcher = direct
      ? createOPDSArchiveTransport(url, { ...credentials, allowSelfSignedCert })
      : request?.webFetch;
    const download = await downloadOPDSFile(
      url,
      { signal, headers: request?.headers },
      onProgress,
      !!direct,
      fetcher,
    );
    try {
      const file = new File([download.blob], getPathFilename(path));
      await verifyComic(file);
      signal.throwIfAborted();
      await appService.writeFile(path, 'Books', file);
    } finally {
      await download.release();
    }
  } else {
    const fetcher = createOPDSArchiveTransport(url, { ...credentials, allowSelfSignedCert });
    const tempDir = `${getDir(book)}/offline-download-${uniqueId()}`;
    const temp = `${tempDir}/${getPathFilename(path)}`;
    await appService.createDir(tempDir, 'Books', true);
    const absoluteTemp = await appService.resolveFilePath(temp, 'Books');
    const absolutePath = await appService.resolveFilePath(path, 'Books');
    try {
      await writeNativeArchive(await fetcher(url, { signal }), absoluteTemp, onProgress, signal);
      const file = (await appService.openFile(temp, 'Books')) as ClosableFile;
      try {
        await verifyComic(file);
      } finally {
        await file.close?.();
      }
      signal.throwIfAborted();
      await rename(absoluteTemp, absolutePath);
    } finally {
      await appService.deleteDir(tempDir, 'Books', true).catch(() => undefined);
    }
  }
}

interface ActiveCopy {
  progress?: ProgressPayload;
  listeners: Set<ProgressHandler>;
  done: Promise<void>;
  controller: AbortController;
}

const activeCopies = new Map<string, ActiveCopy>();

function withArchiveCopyLock<T>(
  hash: string,
  action: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request(`readest-opds-archive-copy:${hash}`, { signal }, action)
    : action();
}

export async function deleteOpdsArchiveCopy<T>(book: Book, action: () => Promise<T>): Promise<T> {
  const active = activeCopies.get(book.hash);
  if (active) {
    active.controller.abort();
    await active.done.catch(() => undefined);
  }
  return withArchiveCopyLock(book.hash, action);
}

export function downloadOpdsArchiveForOffline(
  appService: AppService,
  book: Book,
  onProgress: ProgressHandler | undefined,
  signal: AbortSignal,
  redownload = false,
): Promise<void> {
  const active = activeCopies.get(book.hash);
  if (active) {
    if (onProgress && !signal.aborted) {
      active.listeners.add(onProgress);
      if (active.progress) onProgress(active.progress);
      signal.addEventListener('abort', () => active.listeners.delete(onProgress), {
        once: true,
        signal: active.controller.signal,
      });
    }
    return active.done;
  }

  signal.throwIfAborted();
  const controller = new AbortController();
  signal.addEventListener('abort', () => controller.abort(signal.reason), {
    once: true,
    signal: controller.signal,
  });
  const listeners = new Set(onProgress ? [onProgress] : []);
  let copy: ActiveCopy;
  const updateProgress: ProgressHandler = (progress) => {
    copy.progress = progress;
    for (const listener of listeners) listener(progress);
  };
  const done = withArchiveCopyLock(
    book.hash,
    () => writeArchiveForOffline(appService, book, updateProgress, controller.signal, redownload),
    controller.signal,
  ).finally(() => {
    controller.abort();
    activeCopies.delete(book.hash);
  });
  copy = { listeners, done, controller };
  activeCopies.set(book.hash, copy);
  return done;
}
