import { getAIService } from '@/services/dictionaries/providers/contextProvider';
import { getLLMTranslators } from '@/store/customTranslatorStore';
import type { CustomTranslator } from '@/types/translation';
import { getSignedInToken, isCustomTranslatorAllowed } from '@/utils/access';

/**
 * The reader's own AI service to ask who speaks: X-Ray's, or else their first.
 * Readest Cloud's answers only X-Ray and the Context Dictionary, and an
 * on-device model can't hold enough of the book.
 */
export const getSpeakerAI = (token = getSignedInToken()): CustomTranslator | undefined => {
  const own = isCustomTranslatorAllowed(token)
    ? getLLMTranslators().filter(({ type }) => type !== 'apple-intelligence')
    : [];
  const id = getAIService('xray', token)?.id;
  return own.find((service) => service.id === id) ?? own[0];
};
