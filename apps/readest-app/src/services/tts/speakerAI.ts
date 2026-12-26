import { getAIService } from '@/services/dictionaries/providers/contextProvider';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { getLLMTranslators } from '@/store/customTranslatorStore';
import type { CustomTranslator } from '@/types/translation';
import { getSignedInToken, isCustomTranslatorAllowed } from '@/utils/access';

/**
 * The reader's own AI services that can tell who speaks. Readest Cloud's
 * answers only X-Ray and the Context Dictionary, and an on-device model can't
 * hold enough of the book.
 */
export const getSpeakerAIs = (token = getSignedInToken()): CustomTranslator[] =>
  isCustomTranslatorAllowed(token)
    ? getLLMTranslators().filter(({ type }) => type !== 'apple-intelligence')
    : [];

/** The one to ask: the reader's choice, or else X-Ray's, or else their first. */
export const getSpeakerAI = (token = getSignedInToken()): CustomTranslator | undefined => {
  const own = getSpeakerAIs(token);
  const { speakerTranslatorId } = useCustomDictionaryStore.getState().settings;
  return (
    own.find(({ id }) => id === speakerTranslatorId) ??
    own.find(({ id }) => id === getAIService('xray', token)?.id) ??
    own[0]
  );
};
