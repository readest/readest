import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import { PiSpinner, PiArrowsClockwise } from 'react-icons/pi';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { getAIService, READEST_CLOUD_AI } from '@/services/dictionaries/providers/contextProvider';
import { buildCustomTranslator } from '@/services/translators/custom';
import { isOnDeviceLLMSupported } from '@/services/translators/custom/onDevice';
import { getOnDeviceLLMStatus } from '@/utils/bridge';
import { fetchOpenRouterModels } from '@/services/ai/providers/OpenRouterProvider';
import type { CustomTranslator, CustomTranslatorType } from '@/types/translation';
import { fillPlaceholders } from '@/utils/extraBody';
import { randomMd5 } from '@/utils/misc';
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
  'https://api.deepseek.com/v1',
  'https://openrouter.ai/api/v1',
  'https://api.siliconflow.cn/v1',
  'https://generativelanguage.googleapis.com/v1beta/openai',
  'http://127.0.0.1:11434/v1',
  'http://127.0.0.1:1234/v1',
];

type Draft = Omit<CustomTranslator, 'id' | 'addedAt' | 'updatedAt'>;

interface CustomTranslatorEditorProps {
  translator?: CustomTranslator;
  /** What a new entry is: an AI service, for every AI feature, or a DeepL translator. */
  newType?: 'openai-compatible' | 'deepl';
  parentLabel: string;
  targetLang: string;
  onBack: () => void;
}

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

const CustomTranslatorEditor: React.FC<CustomTranslatorEditorProps> = ({
  translator,
  newType = 'openai-compatible',
  parentLabel,
  targetLang,
  onBack,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const [draft, setDraft] = useState<Draft>(
    translator ?? {
      type: newType,
      name: '',
      baseUrl: newType === 'deepl' ? undefined : BASE_URL_PRESETS[0],
    },
  );
  const [models, setModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [onDeviceAvailable, setOnDeviceAvailable] = useState(false);
  const requestOptions = useRequestOptions(translator);

  useEffect(() => {
    if (!isOnDeviceLLMSupported()) return;
    getOnDeviceLLMStatus()
      .then(({ available }) => setOnDeviceAvailable(available))
      .catch(() => {});
  }, []);

  const isOnDevice = draft.type === 'apple-intelligence';
  const isOpenAI = draft.type === 'openai-compatible';
  const isLLM = isOpenAI || isOnDevice;
  const canSave =
    !!draft.name.trim() &&
    (isOnDevice || (isOpenAI ? !!draft.baseUrl?.trim() && !!draft.model?.trim() : !!draft.apiKey));

  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setResult(null);
  };

  // Hidden for the other types, which take neither field.
  const readOptions = () => (isOpenAI ? requestOptions.read() : {});

  const handleFetchModels = async () => {
    const options = requestOptions.read();
    if (!options) return;
    setFetchingModels(true);
    try {
      const list = await fetchOpenRouterModels(
        draft.baseUrl ?? '',
        draft.apiKey ?? '',
        undefined,
        fillPlaceholders(options.customHeaders, { session: randomMd5() }),
      );
      setModels(list.map((m) => m.id));
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTest = async () => {
    const options = readOptions();
    if (!options) return;
    setTesting(true);
    setResult(null);
    try {
      const provider = buildCustomTranslator({
        ...draft,
        ...options,
        id: 'test',
        addedAt: 0,
        updatedAt: 0,
      });
      const [text] = await provider.translate(['Hello, world.'], 'AUTO', targetLang);
      setResult({ ok: true, text: text ?? '' });
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  /** Without a choice, features ask the reader's own first service: keep them on Readest Cloud's. */
  const stayOnReadestCloud = () => {
    useCustomDictionaryStore.getState().setContextTranslatorId(READEST_CLOUD_AI);
    // The dictionaries' other settings may not be loaded, so set only this one.
    const { settings, setSettings } = useSettingsStore.getState();
    const dictionarySettings = {
      ...settings.dictionarySettings,
      contextTranslatorId: READEST_CLOUD_AI,
    };
    setSettings({ ...settings, dictionarySettings });
  };

  const handleSave = () => {
    const options = readOptions();
    if (!options) return;
    const store = useCustomTranslatorStore.getState();
    const cleaned: Draft = {
      ...draft,
      name: draft.name.trim(),
      baseUrl: isOpenAI ? draft.baseUrl?.trim() : undefined,
      apiKey: isOnDevice ? undefined : draft.apiKey,
      model: isOpenAI ? draft.model?.trim() : undefined,
      temperature: isLLM ? draft.temperature : undefined,
      thinking: isOpenAI ? draft.thinking : undefined,
      ...options,
    };
    if (!translator && isLLM && getAIService('dictionary')?.id === READEST_CLOUD_AI) {
      stayOnReadestCloud();
    }
    if (translator) store.updateTranslator(translator.id, cleaned);
    else store.addTranslator(cleaned);
    void store.saveCustomTranslators(envConfig);
    onBack();
  };

  const handleDelete = () => {
    if (!translator) return;
    const store = useCustomTranslatorStore.getState();
    store.removeTranslator(translator.id);
    void store.saveCustomTranslators(envConfig);
    onBack();
  };

  const inputClass = 'input input-sm eink-bordered w-full';

  return (
    <div className='my-4 w-full space-y-6'>
      <SubPageHeader
        parentLabel={parentLabel}
        currentLabel={
          translator ? translator.name : isLLM ? _('Add AI Service') : _('Add DeepL Translator')
        }
        description={
          isLLM
            ? _(
                'Use your own API key with an OpenAI-compatible service. Requests go directly from this device to the service.',
              )
            : _('Use your own DeepL API key. Requests go directly from this device to the service.')
        }
        onBack={onBack}
      />

      <BoxedList>
        {isLLM && (onDeviceAvailable || isOnDevice) && (
          <SettingsRow label={_('Type')}>
            <SettingsSelect
              value={draft.type}
              onChange={(e) => {
                const type = e.target.value as CustomTranslatorType;
                update({
                  type,
                  name: draft.name || (type === 'apple-intelligence' ? 'Apple Intelligence' : ''),
                });
              }}
              ariaLabel={_('Type')}
              disabled={!!translator}
              options={[
                { value: 'openai-compatible', label: _('OpenAI Compatible') },
                { value: 'apple-intelligence', label: _('Apple Intelligence (On-Device)') },
              ]}
            />
          </SettingsRow>
        )}
        <Field id='ct-name' label={_('Name')}>
          <input
            id='ct-name'
            type='text'
            className={inputClass}
            value={draft.name}
            onChange={(e) => update({ name: e.target.value })}
            placeholder={isOnDevice ? 'Apple Intelligence' : isLLM ? 'DeepSeek' : 'DeepL'}
          />
        </Field>
        {isOpenAI && (
          <Field id='ct-base-url' label={_('Base URL')}>
            <input
              id='ct-base-url'
              type='text'
              dir='ltr'
              className={`${inputClass} rtl:text-right`}
              value={draft.baseUrl ?? ''}
              onChange={(e) => update({ baseUrl: e.target.value })}
              list='custom-translator-base-urls'
              placeholder={BASE_URL_PRESETS[0]}
            />
            <datalist id='custom-translator-base-urls'>
              {BASE_URL_PRESETS.map((url) => (
                <option key={url} value={url} />
              ))}
            </datalist>
          </Field>
        )}
        {!isOnDevice && (
          <Field id='ct-api-key' label={_('API Key')}>
            <input
              id='ct-api-key'
              type='password'
              className={inputClass}
              value={draft.apiKey ?? ''}
              onChange={(e) => update({ apiKey: e.target.value || undefined })}
              placeholder={isLLM ? _('Optional for local servers') : 'xxxxxxxx:fx'}
              autoComplete='off'
            />
          </Field>
        )}
        {isOpenAI && (
          <Field id='ct-model' label={_('Model')}>
            <div className='flex w-full gap-2'>
              <input
                id='ct-model'
                type='text'
                className={clsx(inputClass, 'flex-1')}
                value={draft.model ?? ''}
                onChange={(e) => update({ model: e.target.value })}
                list='custom-translator-models'
                placeholder='deepseek-chat'
              />
              <button
                type='button'
                className='btn btn-ghost btn-sm eink-bordered'
                onClick={handleFetchModels}
                disabled={fetchingModels || !draft.baseUrl}
                title={_('Fetch Models')}
                aria-label={_('Fetch Models')}
              >
                {fetchingModels ? (
                  <PiSpinner className='size-4 animate-spin' />
                ) : (
                  <PiArrowsClockwise className='size-4' />
                )}
              </button>
            </div>
            <datalist id='custom-translator-models'>
              {models.map((id) => (
                <option key={id} value={id} />
              ))}
            </datalist>
          </Field>
        )}
        {isLLM && (
          <Field id='ct-temperature' label={_('Temperature')}>
            <input
              id='ct-temperature'
              type='number'
              className={inputClass}
              min={0}
              max={2}
              step={0.1}
              value={draft.temperature ?? ''}
              onChange={(e) =>
                update({ temperature: e.target.value === '' ? undefined : Number(e.target.value) })
              }
              placeholder={_('Default')}
            />
          </Field>
        )}
        {isOpenAI && (
          <SettingsRow label={_('Thinking')}>
            <SettingsSelect
              value={draft.thinking ?? 'default'}
              onChange={(e) => update({ thinking: e.target.value === 'off' ? 'off' : undefined })}
              ariaLabel={_('Thinking')}
              options={[
                { value: 'default', label: _('Default') },
                { value: 'off', label: _('Off') },
              ]}
            />
          </SettingsRow>
        )}
        <SettingsSwitchRow
          label={_('Enabled')}
          checked={!draft.disabled}
          onChange={() => update({ disabled: !draft.disabled || undefined })}
        />
      </BoxedList>

      {isOpenAI && (
        <RequestOptionsFields
          idPrefix='ct'
          options={requestOptions}
          onEdit={() => update({})}
          headersPlaceholder='X-Session-Id: {{session}}'
          headersHint={_(
            '{{placeholder}} becomes an ID that stays the same while you translate a book',
            { placeholder: '{{session}}' },
          )}
          bodyPlaceholder={'{\n  "top_p": 0.9\n}'}
        />
      )}

      <div className='flex flex-col gap-3 px-4'>
        {result && (
          <p className={clsx('break-words text-sm', result.ok ? 'text-success' : 'text-error')}>
            {result.ok ? `${_('Test translation')}: ${result.text}` : _(result.text)}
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

      {translator && (
        <BoxedList>
          <button
            type='button'
            className='text-error w-full py-3 text-start'
            onClick={handleDelete}
          >
            {isLLM ? _('Delete') : _('Delete Translator')}
          </button>
        </BoxedList>
      )}
    </div>
  );
};

export default CustomTranslatorEditor;
