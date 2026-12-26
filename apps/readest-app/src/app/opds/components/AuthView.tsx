import { CachedImage } from '@/components/CachedImage';
import { useTranslation } from '@/hooks/useTranslation';
import type { OPDSAuthDocument } from '../utils/opdsAuth';

interface AuthViewProps {
  doc: OPDSAuthDocument;
  onSignIn: () => void;
  onGenerateCachedImageUrl: (url: string) => Promise<string>;
}

/** The catalog's sign-in, from the Authentication Document its 401 carried (#8711). */
export function AuthView({ doc, onSignIn, onGenerateCachedImageUrl }: AuthViewProps) {
  const _ = useTranslation();
  return (
    <div className='flex h-full items-center justify-center p-4'>
      <div className='flex max-w-md flex-col items-center gap-4 text-center'>
        {doc.logo && (
          <CachedImage
            src={doc.logo}
            alt={doc.title}
            width={240}
            height={48}
            className='h-12 w-auto object-contain'
            onGenerateCachedImageUrl={onGenerateCachedImageUrl}
            fallback={<></>}
          />
        )}
        {doc.title && <h1 className='text-xl font-bold'>{doc.title}</h1>}
        {doc.description && doc.description !== doc.title && (
          <p className='text-base-content/70'>{doc.description}</p>
        )}
        <p className='text-base-content/70 text-sm'>{_('Sign-in opens in your browser.')}</p>
        <button className='btn btn-primary' onClick={onSignIn}>
          {_('Sign In')}
        </button>
      </div>
    </div>
  );
}
