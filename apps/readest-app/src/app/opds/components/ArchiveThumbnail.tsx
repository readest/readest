'use client';

import Image from 'next/image';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { OPDSArchiveThumbnailLoader } from '@/services/opds/archiveThumbnails';

export function ArchiveThumbnail({
  url,
  version,
  load,
  className,
  sizes,
  alt,
  fallback,
}: {
  url: string;
  version?: string;
  load: OPDSArchiveThumbnailLoader;
  className: string;
  sizes: string;
  alt: string;
  fallback: ReactNode;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [image, setImage] = useState<{
    load: OPDSArchiveThumbnailLoader;
    src: string;
    onError: () => void;
  }>();

  useEffect(() => {
    if (!element.current || typeof IntersectionObserver === 'undefined') return;
    let request: ReturnType<OPDSArchiveThumbnailLoader> | undefined;
    let objectURL: string | undefined;
    let active = true;

    const clear = () => {
      request?.release();
      request = undefined;
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = undefined;
    };

    const observer = new IntersectionObserver((entries) => {
      if (!active) return;
      const entry = entries[entries.length - 1];
      if (!entry?.isIntersecting) {
        clear();
        setImage(undefined);
        return;
      }
      if (request) return;
      const visibleRequest = load(url, version);
      request = visibleRequest;
      void visibleRequest.result.then((cover) => {
        if (!cover || request !== visibleRequest) return;
        objectURL = URL.createObjectURL(cover);
        setImage({
          load,
          src: objectURL,
          onError: () => {
            if (request !== visibleRequest) return;
            clear();
            setImage(undefined);
          },
        });
      });
    });
    observer.observe(element.current);
    return () => {
      active = false;
      observer.disconnect();
      clear();
    };
  }, [url, version, load]);

  return (
    <span ref={element} className='absolute inset-0'>
      {image?.load === load ? (
        <Image
          src={image.src}
          alt={alt}
          fill
          unoptimized
          className={className}
          sizes={sizes}
          onError={image.onError}
        />
      ) : (
        fallback
      )}
    </span>
  );
}
