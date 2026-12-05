'use client';

import { useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { useTranslation } from '@/hooks/useTranslation';
import { getAcquisitionLinks } from '@/services/opds/feedChecker';
import { getFormatName, isAudioLink, pickPreferredLink } from '@/services/opds/formats';
import { getOPDSLocalizedText } from '@/services/opds/metadata';
import type { OPDSPublication } from '@/types/opds';
import { MIME, parseMediaType } from '../utils/opdsUtils';

export const getBatchDownloadLinks = (publication: OPDSPublication) =>
  getAcquisitionLinks(publication).filter(
    (link) => parseMediaType(link.type)?.mediaType !== MIME.HTML && !isAudioLink(link),
  );

export interface BatchDownloadItem {
  publication: OPDSPublication;
  link: ReturnType<typeof getBatchDownloadLinks>[number];
}

export type DownloadBatch = (
  items: BatchDownloadItem[],
  onProgress: (processed: number) => void,
) => Promise<string[]>;

interface BatchDownloadDialogProps {
  publications: OPDSPublication[];
  onDownload: DownloadBatch;
  onClose: (completed: boolean) => void;
}

export function BatchDownloadDialog({
  publications,
  onDownload,
  onClose,
}: BatchDownloadDialogProps) {
  const _ = useTranslation();
  const [rows, setRows] = useState(() =>
    publications.map((publication) => {
      const links = getBatchDownloadLinks(publication);
      return { publication, links, link: pickPreferredLink(links)! };
    }),
  );
  const [processed, setProcessed] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [failed, setFailed] = useState<string[] | null>(null);
  // Dialog binds Escape and Android Back once per open, and its backdrop
  // ignores `dismissible`: every way out reads the queue's state from here.
  const closeRef = useRef(() => {});
  closeRef.current = () => {
    if (!downloading) onClose(failed !== null);
  };

  const handleDownload = async () => {
    setDownloading(true);
    try {
      setFailed(await onDownload(rows, setProcessed));
    } catch {
      setFailed(
        rows.map(
          ({ publication }) => getOPDSLocalizedText(publication.metadata.title) || _('Untitled'),
        ),
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog
      isOpen
      title={_('Download Selected Books')}
      dismissible={!downloading}
      onClose={() => closeRef.current()}
      boxClassName='sm:max-w-lg sm:h-auto'
      contentClassName='px-4! py-3!'
    >
      <ul className='divide-base-content/10 divide-y'>
        {rows.map(({ publication, link, links }, index) => {
          const title = getOPDSLocalizedText(publication.metadata.title) || _('Untitled');
          return (
            <li key={index} className='flex min-w-0 items-center justify-between gap-3 py-2'>
              <span className='min-w-0 wrap-break-word'>{title}</span>
              {links.length > 1 ? (
                <select
                  aria-label={title}
                  className='select select-sm eink-bordered w-28 shrink-0'
                  disabled={downloading || failed !== null}
                  value={link.href}
                  onChange={(event) => {
                    const next = links.find((candidate) => candidate.href === event.target.value);
                    if (next)
                      setRows((current) =>
                        current.map((row, i) => (i === index ? { ...row, link: next } : row)),
                      );
                  }}
                >
                  {links.map((option, optionIndex) => (
                    <option key={optionIndex} value={option.href}>
                      {getFormatName(option) || option.title || _('Download')}
                    </option>
                  ))}
                </select>
              ) : (
                <span className='shrink-0 text-sm'>{getFormatName(link)}</span>
              )}
            </li>
          );
        })}
      </ul>
      {(downloading || failed !== null) && (
        <div className='flex items-center gap-3 py-3'>
          <progress
            aria-label={_('Downloads Processed')}
            className='progress flex-1'
            value={processed}
            max={rows.length}
          />
          <span className='tabular-nums' role='status'>
            {processed} / {rows.length}
          </span>
        </div>
      )}
      {!!failed?.length && (
        <div role='alert' className='text-error py-2 text-sm'>
          {_('Failed to download:')} {failed.join(', ')}
        </div>
      )}
      <div className='flex justify-end gap-2 py-2'>
        {failed !== null ? (
          <button type='button' className='btn btn-contrast' onClick={() => onClose(true)}>
            {_('Done')}
          </button>
        ) : (
          <>
            <button
              type='button'
              className='btn btn-ghost'
              disabled={downloading}
              onClick={() => onClose(false)}
            >
              {_('Cancel')}
            </button>
            <button
              type='button'
              className='btn btn-contrast'
              disabled={downloading}
              onClick={() => void handleDownload()}
            >
              {_('Download')}
            </button>
          </>
        )}
      </div>
    </Dialog>
  );
}
