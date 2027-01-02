import { Suspense } from 'react';
import AuthorizeApp from './AuthorizeApp';

export default function Page() {
  // The client child reads the request with useSearchParams, which Next 16
  // requires to be wrapped in Suspense.
  return (
    <Suspense fallback={null}>
      <AuthorizeApp />
    </Suspense>
  );
}
