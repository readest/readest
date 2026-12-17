import { IconType } from 'react-icons';
import { FiSearch } from 'react-icons/fi';
import { FiCopy } from 'react-icons/fi';
import { FiLink } from 'react-icons/fi';
import { FiShare } from 'react-icons/fi';
import { MdQrCode2 } from 'react-icons/md';
import { FiImage } from 'react-icons/fi';
import { PiHighlighterFill } from 'react-icons/pi';
import { LuBookA, LuBookOpenText, LuBookPlus, LuScanSearch, LuSparkles } from 'react-icons/lu';
import { BsPencilSquare } from 'react-icons/bs';
import { BsTranslate } from 'react-icons/bs';
import { FaHeadphones } from 'react-icons/fa6';
import { IoIosBuild } from 'react-icons/io';
import { AnnotationToolType } from '@/types/annotator';
import { isSystemDictionarySupported } from '@/services/dictionaries/systemDictionary';
import { stubTranslation as _ } from '@/utils/misc';

type AnnotationToolButton = {
  type: AnnotationToolType;
  label: string;
  tooltip: string;
  Icon: IconType;
  quickAction?: boolean;
};

function createAnnotationToolButtons<T extends AnnotationToolType>(
  buttons: AnnotationToolType extends T
    ? {
        [K in T]: {
          type: K;
          label: string;
          tooltip: string;
          Icon: IconType;
          quickAction?: boolean;
        };
      }[T][]
    : never,
): AnnotationToolButton[] {
  return buttons;
}

export const annotationToolButtons = createAnnotationToolButtons([
  {
    type: 'copy',
    label: _('Copy'),
    tooltip: _('Copy text after selection'),
    Icon: FiCopy,
    quickAction: true,
  },
  {
    type: 'copylink',
    label: _('Copy Link'),
    tooltip: _('Copy link to text after selection'),
    Icon: FiLink,
  },
  {
    type: 'highlight',
    label: _('Highlight'),
    tooltip: _('Highlight text after selection'),
    Icon: PiHighlighterFill,
    quickAction: true,
  },
  {
    type: 'annotate',
    label: _('Annotate'),
    tooltip: _('Annotate text after selection'),
    Icon: BsPencilSquare,
  },
  {
    type: 'search',
    label: _('Search'),
    tooltip: _('Search text after selection'),
    Icon: FiSearch,
    quickAction: true,
  },
  {
    type: 'dictionary',
    label: _('Dictionary'),
    tooltip: _('Look up text in dictionary after selection'),
    Icon: LuBookA,
    quickAction: true,
  },
  {
    type: 'contextdictionary',
    label: _('Context Dictionary'),
    tooltip: _('Look up text in the context dictionary after selection'),
    Icon: LuSparkles,
  },
  {
    type: 'xray',
    label: _('X-Ray'),
    tooltip: _('Look up text in the X-Ray after selection'),
    Icon: LuScanSearch,
  },
  {
    type: 'askai',
    label: _('Ask AI'),
    tooltip: _('Summarize the selected text with AI'),
    Icon: LuSparkles,
  },
  {
    type: 'systemdictionary',
    label: _('System Dictionary'),
    tooltip: _('Look up text in the system dictionary after selection'),
    Icon: LuBookOpenText,
    quickAction: true,
  },
  {
    type: 'vocabulary',
    label: _('Add to Vocabulary'),
    tooltip: _('Add the selected word to the vocabulary list'),
    Icon: LuBookPlus,
  },
  {
    type: 'translate',
    label: _('Translate'),
    tooltip: _('Translate text after selection'),
    Icon: BsTranslate,
    quickAction: true,
  },
  {
    type: 'tts',
    label: _('Speak'),
    tooltip: _('Read text aloud after selection'),
    Icon: FaHeadphones,
    quickAction: true,
  },
  {
    type: 'proofread',
    label: _('Proofread'),
    tooltip: _('Proofread text after selection'),
    Icon: IoIosBuild,
  },
  {
    type: 'share',
    label: _('Share'),
    tooltip: _('Share text after selection'),
    Icon: FiShare,
    quickAction: true,
  },
  {
    type: 'shareqr',
    label: _('Share as QR Code'),
    tooltip: _('Show a QR code for the selected text'),
    Icon: MdQrCode2,
  },
  {
    type: 'quotecard',
    label: _('Quote Card'),
    tooltip: _('Create a quote card image from the selection'),
    Icon: FiImage,
  },
]);

export const annotationToolQuickActions = annotationToolButtons.filter(
  (button) => button.quickAction,
);

// The quick actions to offer here: System Dictionary needs the OS's (#8016).
export const getOfferedQuickActions = () =>
  annotationToolQuickActions.filter(
    (button) => button.type !== 'systemdictionary' || isSystemDictionarySupported(),
  );
