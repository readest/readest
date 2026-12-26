import clsx from 'clsx';
import { getLocale } from '@/utils/misc';

/**
 * The book a word was looked up in, and when. The line takes the title's
 * direction, so a long title is cut at its end. The date is kept apart: an
 * Arabic one has right-to-left marks between its numbers, which split around
 * an English title on the same line.
 */
const SourceLine = ({
  bookTitle,
  at,
  className,
}: {
  bookTitle?: string;
  at: number;
  className: string;
}) => (
  <span
    dir='auto'
    className={clsx(
      'not-eink:opacity-60 truncate [text-align:-webkit-match-parent] [text-align:match-parent]',
      className,
    )}
  >
    {bookTitle && `${bookTitle} · `}
    <bdi>{new Date(at).toLocaleDateString(getLocale())}</bdi>
  </span>
);

export default SourceLine;
