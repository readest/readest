// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({ selfHosted: false }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => {
  const env = { envConfig: {} };
  return { useEnv: () => env };
});
vi.mock('@/utils/access', () => ({
  getSignedInToken: () => 'token',
  getAccessToken: async () => 'token',
  isCustomTranslatorAllowed: () => true,
  isSelfHosted: () => access.selfHosted,
}));

import CustomTranslatorEditor from '@/components/settings/CustomTranslatorEditor';
import { getAIService } from '@/services/dictionaries/providers/contextProvider';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import type { CustomTranslator } from '@/types/translation';

const own = (id: string): CustomTranslator => ({
  id,
  type: 'openai-compatible',
  name: id,
  baseUrl: 'https://llm.example.com/v1',
  model: 'm',
  addedAt: 1,
  updatedAt: 1,
});
const initial = useCustomDictionaryStore.getState();
const saveCustomTranslators = vi.fn(async () => {});
const saveCustomDictionaries = vi.fn(async () => {});
// The dictionaries' settings as saved, which AI Services may open before they load.
const saved = { ...initial.settings, fontScale: 1.5 };

const add = async (newType?: 'deepl') => {
  render(
    <CustomTranslatorEditor newType={newType} parentLabel='' targetLang='en' onBack={() => {}} />,
  );
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Mine' } });
  if (newType) fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'k' } });
  else fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'm' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saveCustomTranslators).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve));
};
const asked = () => (['dictionary', 'xray'] as const).map((f) => getAIService(f)?.name);

beforeEach(() => {
  access.selfHosted = false;
  useCustomTranslatorStore.setState({ translators: [], loaded: true, saveCustomTranslators });
  useCustomDictionaryStore.setState({
    settings: initial.settings,
    loadCustomDictionaries: async () => {
      useCustomDictionaryStore.setState({ settings: saved });
      return true;
    },
    saveCustomDictionaries,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useCustomDictionaryStore.setState(initial);
});

describe('adding an AI service', () => {
  it("leaves a reader who asked Readest Cloud's AI on it, with their other settings", async () => {
    expect(asked()).toEqual(['Readest Cloud AI', 'Readest Cloud AI']);
    await add();
    expect(asked()).toEqual(['Readest Cloud AI', 'Readest Cloud AI']);
    expect(saveCustomDictionaries).toHaveBeenCalledTimes(1);
    expect(useCustomDictionaryStore.getState().settings.fontScale).toBe(1.5);
  });

  it('leaves a reader who asked a service of their own on that one', async () => {
    useCustomTranslatorStore.setState({ translators: [own('first')] });
    expect(asked()).toEqual(['first', 'first']);
    await add();
    expect(asked()).toEqual(['first', 'first']);
    expect(saveCustomDictionaries).not.toHaveBeenCalled();
  });

  it('is asked at once on a self-hosted server, which has no other', async () => {
    access.selfHosted = true;
    await add();
    expect(asked()).toEqual(['Mine', 'Mine']);
    expect(saveCustomDictionaries).not.toHaveBeenCalled();
  });

  it('changes nothing for a DeepL translator', async () => {
    await add('deepl');
    expect(saveCustomDictionaries).not.toHaveBeenCalled();
  });
});
