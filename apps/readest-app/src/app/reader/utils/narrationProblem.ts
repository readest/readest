import type { TranslationFunc } from '@/hooks/useTranslation';
import type { OverlayProblem } from '@/services/tts/mediaOverlay';

const getReason = (
  _: TranslationFunc,
  problem: OverlayProblem,
  playsAudiobook: boolean,
): string => {
  switch (problem) {
    case 'abs-removed':
      return _('Audiobookshelf server not found');
    case 'abs-sign-in':
      return _('Failed to connect to the Audiobookshelf server. Check the URL and credentials.');
    case 'abs-unreachable':
      return _('Unable to connect to {{server}}', { server: 'Audiobookshelf' });
    case 'bookorbit-sign-in':
      return _('Could not sign in to BookOrbit for audiobooks');
    case 'bookorbit-unreachable':
      return _('Unable to connect to {{server}}', { server: 'BookOrbit' });
    case 'codec':
      // The device's own player still plays the chapters.
      return playsAudiobook ? '' : _("The audiobook's format can't be played on this device");
    case 'other-length':
      return _("The audiobook's length doesn't match this book's narration");
    case 'not-loaded':
      return '';
  }
};

/** What Read Aloud does without the book's recording, and why when that is known. */
export const getNarrationProblemMessage = (
  _: TranslationFunc,
  problem: OverlayProblem,
  playsAudiobook: boolean,
): string =>
  [
    playsAudiobook
      ? _('Playing the audiobook without text highlighting')
      : _('Narration unavailable, reading with another voice'),
    getReason(_, problem, playsAudiobook),
  ]
    .filter(Boolean)
    .join('\n');

/** Whether the problem can pass by itself, so that trying again makes sense. */
export const isPassingNarrationProblem = (problem: OverlayProblem): boolean =>
  problem === 'abs-unreachable' || problem === 'bookorbit-unreachable' || problem === 'not-loaded';

/** Whether it stays until the reader pairs another audiobook or changes device. */
export const isLastingNarrationProblem = (problem: OverlayProblem): boolean =>
  problem === 'codec' || problem === 'other-length';
