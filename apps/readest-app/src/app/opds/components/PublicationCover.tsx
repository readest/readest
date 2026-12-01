'use client';

import Image from 'next/image';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { CachedImage } from '@/components/CachedImage';
import { findStreamableOpdsArchive } from '@/services/opds/archiveStream';
import { readOpdsArchiveThumbnail } from '@/services/opds/archiveThumbnail';
import type { OPDSPublication } from '@/types/opds';

type CoverImageProps = Pick<ComponentProps<typeof CachedImage>, 'alt' | 'className' | 'sizes'>;

function VisibleArchiveCover({
  url,
  catalogId,
  fallback,
  ...image
}: CoverImageProps & { url: string; catalogId: string; fallback: ReactNode }) {
  const element = useRef<HTMLSpanElement>(null);
  const [imageSource, setImageSource] = useState<{ src: string; discard: () => void }>();
  useEffect(() => {
    if (!element.current || typeof IntersectionObserver === 'undefined') return;
    let request: AbortController | undefined;
    let objectUrl: string | undefined;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.at(-1)?.isIntersecting) {
        if (!objectUrl) {
          request?.abort();
          request = undefined;
        }
        return;
      }
      if (request || objectUrl) return;
      const controller = new AbortController();
      request = controller;
      void readOpdsArchiveThumbnail(url, catalogId, controller.signal).then((cover) => {
        if (!cover || controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(cover);
        setImageSource({
          src: objectUrl,
          discard: () => {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            objectUrl = undefined;
            setImageSource(undefined);
          },
        });
        observer.disconnect();
      });
    });
    observer.observe(element.current);
    return () => {
      observer.disconnect();
      request?.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, catalogId]);

  return (
    <span ref={element} className='absolute inset-0'>
      {imageSource ? (
        <Image {...image} src={imageSource.src} fill unoptimized onError={imageSource.discard} />
      ) : (
        fallback
      )}
    </span>
  );
}

export function PublicationCover({
  publication,
  catalogId,
  resolve,
  ...image
}: ComponentProps<typeof CachedImage> & {
  publication: OPDSPublication;
  catalogId?: string;
  resolve: (href: string) => string;
}) {
  const fallback = <CachedImage {...image} />;
  if (image.src || catalogId === undefined) return fallback;
  const url = findStreamableOpdsArchive(publication.links, resolve);
  return url ? (
    <VisibleArchiveCover
      key={JSON.stringify([url, catalogId, image.cacheVersion])}
      url={url}
      catalogId={catalogId}
      fallback={fallback}
      alt={image.alt}
      className={image.className}
      sizes={image.sizes}
    />
  ) : (
    fallback
  );
}
