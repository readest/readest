import { useEffect, useState } from 'react';
import { BoxedList, SettingsRow, SettingsSelect } from '@/components/settings/primitives';
import Spinner from '@/components/Spinner';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { type Dialogue, paragraphKey, whoSpeaks } from '@/services/tts/roleVoices';
import { type KnownSpeakers, loadSectionSpeakers, pickSpeaker } from '@/services/tts/speakerStore';
import type { TTSCharacter } from '@/services/tts/types';
import { eventDispatcher } from '@/utils/event';

type TTSSpeakersViewProps = {
  bookHash: string;
  section: number;
  characters: TTSCharacter[];
  onListDialogue: (section: number) => Promise<Dialogue[]>;
};

/** The quotes of a chapter, and who says each: the reader can pick someone else. */
export const TTSSpeakersView = ({
  bookHash,
  section,
  characters,
  onListDialogue,
}: TTSSpeakersViewProps) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [chapter, setChapter] = useState<{ paragraphs: Dialogue[]; known: KnownSpeakers }>();

  useEffect(() => {
    let current = true;
    setChapter(undefined);
    void (async () => {
      const paragraphs = await onListDialogue(section);
      const known = await loadSectionSpeakers(appService!, bookHash, section);
      if (current) setChapter({ paragraphs, known });
    })();
    return () => {
      current = false;
    };
  }, [appService, bookHash, section, onListDialogue]);

  if (!chapter) return <Spinner loading />;
  const { paragraphs, known } = chapter;

  const pick = async (paragraph: Dialogue, at: number, id: string) => {
    // Whom it would be anyway needs no pick.
    const automatic = whoSpeaks(paragraph, characters, { found: known.found });
    const speaker = id === (automatic[at]?.id ?? '') ? null : id;
    try {
      const key = paragraphKey(paragraph.text);
      await pickSpeaker(appService!, bookHash, section, key, at, speaker);
      setChapter({
        paragraphs,
        known: await loadSectionSpeakers(appService!, bookHash, section),
      });
    } catch (err) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const options = [
    ...characters.map(({ id, name }) => ({ value: id, label: name })),
    { value: '', label: _('Reading Voice') },
  ];
  const rows = paragraphs.flatMap((paragraph, i) => {
    const speakers = whoSpeaks(paragraph, characters, known);
    return paragraph.quotes.map(({ start, end }, at) => {
      const quote = paragraph.text.slice(start, end).trim();
      return (
        <SettingsRow key={`${i}-${at}`} label={<span dir='auto'>{quote}</span>}>
          <SettingsSelect
            value={speakers[at]?.id ?? ''}
            onChange={(event) => void pick(paragraph, at, event.target.value)}
            ariaLabel={quote}
            options={options}
          />
        </SettingsRow>
      );
    });
  });
  return (
    <div className='settings-content flex w-full flex-col gap-4 pb-4 pt-1'>
      <BoxedList
        description={
          rows.length ? _('Pick someone else where a speaker is wrong.') : _('No quotes in this chapter.')
        }
      >
        {rows}
      </BoxedList>
    </div>
  );
};
