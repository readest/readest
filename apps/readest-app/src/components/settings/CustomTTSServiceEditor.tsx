import React, { useState } from 'react';
import { PiSpinner } from 'react-icons/pi';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useCustomTTSStore } from '@/store/customTTSStore';
import {
  isElevenLabsService,
  isFishService,
  isMiMoService,
  OpenAICompatibleSpeechProvider,
  speechEndpoint,
} from '@/services/tts/providers/openaiCompatible';
import { DEFAULT_PARAGRAPH_PAUSE_MS, MAX_PARAGRAPH_PAUSE_MS } from '@/services/tts/gap';
import type { CustomTTSService } from '@/types/customTTS';
import {
  BoxedList,
  SettingLabel,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from './primitives';
import RequestOptionsFields, { useRequestOptions } from './RequestOptions';
import SubPageHeader from './SubPageHeader';

const BASE_URL_PRESETS = [
  'https://api.openai.com/v1',
  'https://api.siliconflow.cn/v1',
  'http://127.0.0.1:8880/v1',
];

const MODEL_PRESETS = ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd', 'kokoro'];

type Draft = Omit<CustomTTSService, 'id' | 'addedAt' | 'updatedAt'>;

const Field: React.FC<{ id: string; label: string; children: React.ReactNode }> = ({
  id,
  label,
  children,
}) => (
  <div className='flex flex-col gap-2 py-3 pe-4'>
    <SettingLabel as='label' htmlFor={id}>
      {label}
    </SettingLabel>
    {children}
  </div>
);

interface CustomTTSServiceEditorProps {
  service?: CustomTTSService;
  onBack: () => void;
}

const CustomTTSServiceEditor: React.FC<CustomTTSServiceEditorProps> = ({ service, onBack }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const [draft, setDraft] = useState<Draft>(
    service ?? { name: '', baseUrl: BASE_URL_PRESETS[0]!, model: MODEL_PRESETS[0]! },
  );
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  const [voiceCount, setVoiceCount] = useState<number | null>(null);
  const [paragraphPauseInput, setParagraphPauseInput] = useState(() =>
    service?.paragraphPauseMs !== undefined ? String(service.paragraphPauseMs) : '',
  );
  const [paragraphPauseError, setParagraphPauseError] = useState('');
  const requestOptions = useRequestOptions(service);

  const canSave = !!draft.name.trim() && !!draft.baseUrl.trim() && !!draft.model.trim();

  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError('');
    setVoiceCount(null);
  };

  // Null when a field can't be used; it says why itself.
  const cleaned = (): Draft | null => {
    const options = requestOptions.read();
    const rawPause = paragraphPauseInput.trim();
    let paragraphPauseMs: number | undefined;
    let pauseInvalid = false;
    if (rawPause !== '') {
      const parsed = Number(rawPause);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_PARAGRAPH_PAUSE_MS) {
        setParagraphPauseError(
          _('Paragraph pause must be between 0 and {{max}} ms', { max: MAX_PARAGRAPH_PAUSE_MS }),
        );
        pauseInvalid = true;
      } else {
        paragraphPauseMs = Math.round(parsed);
        setParagraphPauseError('');
      }
    } else {
      setParagraphPauseError('');
    }
    if (pauseInvalid || !options) return null;
    return {
      ...draft,
      ...options,
      name: draft.name.trim(),
      baseUrl: draft.baseUrl.trim(),
      model: draft.model.trim(),
      instructions: draft.instructions?.trim() || undefined,
      paragraphPauseMs,
      // A cleared list stays '' rather than undefined, so it syncs.
      voices: draft.voices?.trim(),
    };
  };

  // Lists the service's voices and speaks a short sample with the first one,
  // straight from this device.
  const handleTest = async () => {
    const values = cleaned();
    if (!values) return;
    setTesting(true);
    setError('');
    setVoiceCount(null);
    const test: CustomTTSService = { ...values, id: 'test', addedAt: 0, updatedAt: 0 };
    try {
      const provider = new OpenAICompatibleSpeechProvider(
        () => [test],
        async () => true,
      );
      const voices = await provider.getAllVoices();
      const { audio } = await provider.synthesize(
        {
          lang: 'en',
          text: _('Hello! This is how this voice sounds.'),
          voice: voices[0]!.id,
          pitch: 1,
        },
        new AbortController().signal,
      );
      setVoiceCount(voices.length);
      const isWav = new TextDecoder().decode(audio.slice(0, 4)) === 'RIFF';
      const url = URL.createObjectURL(
        new Blob([audio], { type: isWav ? 'audio/wav' : 'audio/mpeg' }),
      );
      const player = new Audio(url);
      player.onended = () => URL.revokeObjectURL(url);
      await player.play();
    } catch (err) {
      // The URL it tried, so a wrong base URL is easy to spot.
      const message = err instanceof Error ? err.message : String(err);
      setError(`${message}\n${speechEndpoint(test)}`);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    const values = cleaned();
    if (!values) return;
    const store = useCustomTTSStore.getState();
    if (service) store.updateService(service.id, values);
    else store.addService(values);
    void store.saveCustomTTSServices(envConfig);
    onBack();
  };

  const handleDelete = () => {
    if (!service) return;
    const store = useCustomTTSStore.getState();
    store.removeService(service.id);
    void store.saveCustomTTSServices(envConfig);
    onBack();
  };

  const inputClass = 'input input-sm eink-bordered w-full';
  const parsedPause = paragraphPauseInput.trim() === '' ? NaN : Number(paragraphPauseInput);
  const sliderPauseMs = Number.isFinite(parsedPause)
    ? Math.min(MAX_PARAGRAPH_PAUSE_MS, Math.max(0, Math.round(parsedPause)))
    : DEFAULT_PARAGRAPH_PAUSE_MS;

  return (
    <div className='my-4 w-full space-y-6'>
      <SubPageHeader
        parentLabel={_('Custom TTS Services')}
        currentLabel={service ? service.name : _('Add TTS Service')}
        description={_(
          'Use your own API key with an OpenAI-compatible speech service. Requests go directly from this device to the service.',
        )}
        onBack={onBack}
      />

      <BoxedList>
        <Field id='tts-name' label={_('Name')}>
          <input
            id='tts-name'
            type='text'
            className={inputClass}
            value={draft.name}
            onChange={(e) => update({ name: e.target.value })}
            placeholder='OpenAI'
          />
        </Field>
        <Field id='tts-base-url' label={_('Base URL')}>
          <input
            id='tts-base-url'
            type='text'
            dir='ltr'
            className={`${inputClass} rtl:text-right`}
            value={draft.baseUrl}
            onChange={(e) => update({ baseUrl: e.target.value })}
            list='custom-tts-base-urls'
            placeholder={BASE_URL_PRESETS[0]}
          />
          <datalist id='custom-tts-base-urls'>
            {BASE_URL_PRESETS.map((url) => (
              <option key={url} value={url} />
            ))}
          </datalist>
        </Field>
        <Field id='tts-api-key' label={_('API Key')}>
          <input
            id='tts-api-key'
            type='password'
            className={inputClass}
            value={draft.apiKey ?? ''}
            // A cleared key stays '' rather than undefined: it syncs, so
            // other devices drop it too.
            onChange={(e) => update({ apiKey: e.target.value })}
            placeholder={_('Optional for local servers')}
            autoComplete='off'
          />
        </Field>
        <Field id='tts-model' label={_('Model')}>
          <input
            id='tts-model'
            type='text'
            className={inputClass}
            value={draft.model}
            onChange={(e) => update({ model: e.target.value })}
            list='custom-tts-models'
            placeholder={MODEL_PRESETS[0]}
          />
          <datalist id='custom-tts-models'>
            {MODEL_PRESETS.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
        </Field>
        <Field id='tts-voices' label={_('Voices')}>
          <input
            id='tts-voices'
            type='text'
            className={inputClass}
            value={draft.voices ?? ''}
            onChange={(e) => update({ voices: e.target.value })}
            placeholder='Kore, Puck, Zephyr'
          />
        </Field>
        {!isFishService(draft) && !isElevenLabsService(draft) && (
          <Field id='tts-instructions' label={_('Instructions')}>
            <textarea
              id='tts-instructions'
              className='textarea textarea-sm eink-bordered w-full'
              rows={3}
              value={draft.instructions ?? ''}
              onChange={(e) => update({ instructions: e.target.value })}
              placeholder={_('Optional, for models that accept a speaking style')}
            />
          </Field>
        )}
        {!isMiMoService(draft) && !isFishService(draft) && !isElevenLabsService(draft) && (
          <SettingsRow label={_('Format')}>
            <SettingsSelect
              value={draft.responseFormat ?? 'mp3'}
              onChange={(e) =>
                update({ responseFormat: e.target.value as CustomTTSService['responseFormat'] })
              }
              ariaLabel={_('Format')}
              options={[
                { value: 'mp3', label: 'MP3' },
                { value: 'wav', label: 'WAV' },
                { value: 'none', label: _('Default') },
              ]}
            />
          </SettingsRow>
        )}
        <SettingsRow
          label={_('Text per Request')}
          description={
            draft.requestText === 'paragraph' &&
            !isFishService(draft) &&
            !isElevenLabsService(draft) &&
            _('Highlights by paragraph')
          }
        >
          <SettingsSelect
            value={draft.requestText ?? 'sentence'}
            onChange={(e) =>
              update({ requestText: e.target.value as CustomTTSService['requestText'] })
            }
            ariaLabel={_('Text per Request')}
            options={[
              { value: 'sentence', label: _('Sentence') },
              { value: 'paragraph', label: _('Paragraph') },
            ]}
          />
        </SettingsRow>
        <div>
          <SettingsRow
            label={_('Paragraph Pause (ms)')}
            description={_('Silence between paragraphs')}
          >
            <div className='flex shrink-0 items-center gap-2'>
              <input
                type='range'
                className='range range-sm eink-bordered w-28 sm:w-36'
                min={0}
                max={MAX_PARAGRAPH_PAUSE_MS}
                step={50}
                value={sliderPauseMs}
                aria-label={_('Paragraph Pause (ms)')}
                onChange={(e) => {
                  setParagraphPauseInput(e.target.value);
                  setParagraphPauseError('');
                  update({});
                }}
              />
              <input
                id='tts-paragraph-pause'
                type='text'
                inputMode='numeric'
                aria-label={_('Paragraph Pause (ms)')}
                className='settings-content border-base-300/60 eink-bordered hover:bg-base-200/60 focus:bg-base-200/60 focus:border-base-content/40 h-8 w-14 shrink-0 rounded-md border bg-transparent px-1.5 text-center tabular-nums focus:outline-hidden'
                value={paragraphPauseInput}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  setParagraphPauseInput(e.target.value);
                  setParagraphPauseError('');
                  update({});
                }}
                placeholder={String(DEFAULT_PARAGRAPH_PAUSE_MS)}
              />
            </div>
          </SettingsRow>
          {paragraphPauseError && (
            <p className='text-error pb-3 pe-4 text-[0.85em]'>{paragraphPauseError}</p>
          )}
        </div>
        <SettingsSwitchRow
          label={_('Enabled')}
          checked={!draft.disabled}
          onChange={() => update({ disabled: !draft.disabled || undefined })}
        />
      </BoxedList>

      <RequestOptionsFields
        idPrefix='tts'
        options={requestOptions}
        onEdit={() => update({})}
        headersPlaceholder='X-Header-Name: value'
        bodyPlaceholder={'{\n  "voice": null,\n  "voice_id": "{{voice}}"\n}'}
        bodyHint={_('{{placeholder}} becomes the ID of the selected voice', {
          placeholder: '{{voice}}',
        })}
      />

      <div className='flex flex-col gap-3 px-4'>
        {error && <p className='text-error whitespace-pre-line break-words text-sm'>{error}</p>}
        {voiceCount !== null && (
          <p className='text-base-content/70 text-sm'>
            {_('{{count}} voices available', { count: voiceCount })}
          </p>
        )}
        <div className='flex justify-end gap-2'>
          <button
            type='button'
            className='btn btn-ghost btn-sm eink-bordered'
            onClick={handleTest}
            disabled={!canSave || testing}
          >
            {testing ? <PiSpinner className='size-4 animate-spin' /> : _('Test')}
          </button>
          <button
            type='button'
            className='btn btn-contrast btn-sm'
            onClick={handleSave}
            disabled={!canSave}
          >
            {_('Save')}
          </button>
        </div>
      </div>

      {service && (
        <BoxedList>
          <button
            type='button'
            className='text-error w-full py-3 text-start'
            onClick={handleDelete}
          >
            {_('Delete TTS Service')}
          </button>
        </BoxedList>
      )}
    </div>
  );
};

export default CustomTTSServiceEditor;
