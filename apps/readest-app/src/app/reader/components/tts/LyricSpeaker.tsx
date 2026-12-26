import clsx from 'clsx';
import { memo, useState } from 'react';
import { MdArrowDropDown } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import type { Speech } from '@/services/tts/roleVoices';
import type { TTSCharacter } from '@/services/tts/types';

type LyricSpeakerProps = {
  speech: Speech;
  characters: TTSCharacter[];
  onPick: (speech: Speech, id: string) => void;
};

/**
 * Who says a line of the lyric sheet: a tap on the name picks someone else.
 * Memoized: the sheet renders at each sentence, with every name of the chapter.
 */
const LyricSpeaker = memo(({ speech, characters, onPick }: LyricSpeakerProps) => {
  const _ = useTranslation();
  const { speaker } = speech;
  // A chapter has hundreds of names, and a book dozens of characters: a name
  // lists them when it is about to open.
  const [listed, setListed] = useState(false);
  const list = () => setListed(true);
  // iOS gives the name its focus back when the list a tap opened closes, as
  // visible as the keyboard's.
  const [tapped, setTapped] = useState(false);
  return (
    <span
      className={clsx(
        'relative inline-flex items-center rounded-md text-[0.8em] font-normal',
        !tapped &&
          'has-[>select:focus-visible]:ring-base-content/15 has-[>select:focus-visible]:ring-2',
      )}
    >
      <select
        aria-label={_('Change Speaker')}
        value={speaker?.id ?? ''}
        onPointerDown={() => {
          list();
          setTapped(true);
        }}
        onKeyUp={() => setTapped(false)}
        onFocus={list}
        onChange={(event) => onPick(speech, event.target.value)}
        // As tall to a finger as a button, without pushing the lines apart.
        className='select relative -my-3.5 h-11 min-h-0 w-auto cursor-pointer border-0! bg-transparent! bg-none! px-5! text-center text-[length:inherit] shadow-none! [field-sizing:content] focus:outline-hidden! open:outline-hidden!'
      >
        {(listed ? characters : speaker ? [speaker] : []).map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
        {(listed || !speaker) && <option value=''>{_('Reading Voice')}</option>}
      </select>
      <MdArrowDropDown
        aria-hidden
        className='pointer-events-none absolute end-0.5 size-[1.4em] shrink-0'
      />
    </span>
  );
});
LyricSpeaker.displayName = 'LyricSpeaker';

export default LyricSpeaker;
