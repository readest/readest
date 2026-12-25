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
  /** Changes when a search has saved more of them. */
  searched?: string;
  onListDialogue: (section: number) => Promise<Dialogue[] | null>;
};

/** The quotes of a chapter, and who says each: the reader can pick someone else. */
export const TTSSpeakersView = ({
  bookHash,
  section,
  characters,
  searched,
  onListDialogue,
}: TTSSpeakersViewProps) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [paragraphs, setParagraphs] = useState<Dialogue[] | null>(null);
  const [known, setKnown] = useState<KnownSpeakers>();

  useEffect(() => {
    void onListDialogue(section).then(setParagraphs);
  }, [section, onListDialogue]);
  useEffect(() => {
    void loadSectionSpeakers(appService!, bookHash, section).then(setKnown);
  }, [appService, bookHash, section, searched]);

  if (!paragraphs || !known) return <Spinner loading />;

  const pick = async (paragraph: Dialogue, at: number, id: string) => {
    try {
      await pickSpeaker(appService!, bookHash, section, paragraphKey(paragraph.text), at, id);
      setKnown(await loadSectionSpeakers(appService!, bookHash, section));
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
          rows.length
            ? _('Pick someone else where a speaker is wrong.')
            : _('No quotes in this chapter.')
        }
      >
        {rows}
      </BoxedList>
    </div>
  );
};
