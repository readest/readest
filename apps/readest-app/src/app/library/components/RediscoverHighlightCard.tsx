import { useTranslation } from '@/hooks/useTranslation';

interface RediscoverHighlightCardProps {
  text: string;
  title: string;
  author: string;
  onShuffle: () => void;
  onOpen?: () => void;
  onDismiss?: () => void;
}

export default function RediscoverHighlightCard({
  text,
  title,
  author,
  onShuffle,
  onOpen,
  onDismiss,
}: RediscoverHighlightCardProps) {
  const _ = useTranslation();

  return (
    <section
      aria-label={_('Rediscover a highlight')}
      className='eink-bordered border-base-200 bg-base-100 mx-4 my-4 rounded-xl border p-4 sm:mx-6'
    >
      <h2 className='text-base-content/70 mb-3 text-sm font-medium'>
        {_('Rediscover a highlight')}
      </h2>

      <blockquote
        dir='auto'
        className='text-base-content whitespace-pre-wrap break-words text-start text-lg leading-relaxed'
      >
        {text}
      </blockquote>

      <div className='mt-3 min-w-0'>
        <p dir='auto' className='break-words text-start text-sm font-semibold'>
          {title}
        </p>
        <p dir='auto' className='text-base-content/70 break-words text-start text-sm'>
          {author}
        </p>
      </div>

      <div className='mt-4 flex flex-wrap justify-end gap-2'>
        {onDismiss && (
          <button
            type='button'
            onClick={onDismiss}
            className='btn btn-ghost min-h-11 rounded-full px-4 focus-visible:ring-2 focus-visible:ring-base-content/15'
          >
            {_('Hide highlights')}
          </button>
        )}
        {onOpen && (
          <button
            type='button'
            onClick={onOpen}
            className='btn btn-ghost min-h-11 rounded-full px-4 focus-visible:ring-2 focus-visible:ring-base-content/15'
          >
            {_('Open in book')}
          </button>
        )}
        <button
          type='button'
          onClick={onShuffle}
          className='btn btn-ghost min-h-11 rounded-full px-4 focus-visible:ring-2 focus-visible:ring-base-content/15'
        >
          {_('Another quote')}
        </button>
      </div>
    </section>
  );
}
