import { NON_FREE_FONTS } from '@/services/constants';
import { getOSPlatform } from '@/utils/misc';

export const filterNonFreeFonts = (font: string) => {
  return !['android', 'linux'].includes(getOSPlatform()) || !NON_FREE_FONTS.includes(font);
};
