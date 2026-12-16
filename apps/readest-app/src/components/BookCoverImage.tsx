import { useState, type ComponentProps } from 'react';
import type { Book } from '@/types/book';
import { useBookCoverUrl } from '@/hooks/useBookCoverUrl';

type Props = Omit<ComponentProps<'img'>, 'src'> & { book?: Book | null };

/** Show the caller's placeholder while loading and when the cover is missing. */
export function BookCoverImage({ book, children, alt = '', ...props }: Props) {
  const url = useBookCoverUrl(book);
  const [failed, setFailed] = useState<string>();
  if (!url || url === '_blank' || url === failed) return children ?? null;
  return <img {...props} src={url} alt={alt} onError={() => setFailed(url)} />;
}
