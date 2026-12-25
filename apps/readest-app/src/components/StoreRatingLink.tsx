import { MdStarBorder } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import Link from './Link';

const APP_STORE_REVIEW_URL = 'apps.apple.com/app/id6738622779?action=write-review';
const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.bilingify.readest';

/** Opens the store this build came from to rate it. Absent from other builds. */
const StoreRatingLink = () => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const starSize = useResponsiveSize(24);

  const isPlayStore = appService?.isAndroidApp && appService.distChannel === 'playstore';
  const isAppStore =
    (appService?.isIOSApp || appService?.isMacOSApp) && appService.distChannel === 'appstore';
  if (!isPlayStore && !isAppStore) return null;

  // macOS opens an https App Store link in the browser, which can't take a review.
  const appStoreScheme = appService.isMacOSApp ? 'macappstore' : 'https';

  return (
    <Link
      href={isPlayStore ? PLAY_STORE_URL : `${appStoreScheme}://${APP_STORE_REVIEW_URL}`}
      className='focus-visible:ring-base-content/15 mt-4 flex flex-col items-center gap-1 rounded-lg px-4 py-2 text-center text-sm focus-visible:outline-hidden focus-visible:ring-2'
    >
      <span className='flex' aria-hidden='true'>
        {[1, 2, 3, 4, 5].map((star) => (
          <MdStarBorder key={star} size={starSize} />
        ))}
      </span>
      {isPlayStore ? _('Rate Readest on Google Play') : _('Rate Readest on the App Store')}
    </Link>
  );
};

export default StoreRatingLink;
