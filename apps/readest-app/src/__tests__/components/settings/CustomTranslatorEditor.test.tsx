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
import {
  chooseContextService,
  getAIService,
} from '@/services/dictionaries/providers/contextProvider';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useCustomTranslatorStore } from '@/store/customTranslatorStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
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
// The dictionaries' settings as saved, which AI Services may open before they load.
const saved = { ...initial.settings, fontScale: 1.5 };
const savedSettings = () => useSettingsStore.getState().settings.dictionarySettings;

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
  useCustomDictionaryStore.setState({ settings: initial.settings });
  useSettingsStore.setState({ settings: { dictionarySettings: saved } as SystemSettings });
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
    expect(savedSettings()).toEqual({ ...saved, contextTranslatorId: 'readest-cloud' });
  });

  it('keeps a service chosen right after adding it', async () => {
    saveCustomTranslators.mockImplementationOnce(async () => {
      const [mine] = useCustomTranslatorStore.getState().translators;
      setTimeout(() => chooseContextService(mine!.id));
    });
    await add();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getAIService('dictionary')?.name).toBe('Mine');
  });

  it("has kept Readest Cloud's AI by the time the service is saved", async () => {
    const atSave: unknown[] = [];
    saveCustomTranslators.mockImplementationOnce(async () => {
      atSave.push(savedSettings().contextTranslatorId, ...asked());
    });
    await add();
    expect(atSave).toEqual(['readest-cloud', 'Readest Cloud AI', 'Readest Cloud AI']);
  });

  it('leaves a reader who asked a service of their own on that one', async () => {
    useCustomTranslatorStore.setState({ translators: [own('first')] });
    expect(asked()).toEqual(['first', 'first']);
    await add();
    expect(asked()).toEqual(['first', 'first']);
    expect(savedSettings()).toBe(saved);
  });

  it('is asked at once on a self-hosted server, which has no other', async () => {
    access.selfHosted = true;
    await add();
    expect(asked()).toEqual(['Mine', 'Mine']);
    expect(savedSettings()).toBe(saved);
  });

  it('changes nothing for a DeepL translator', async () => {
    await add('deepl');
    expect(savedSettings()).toBe(saved);
  });
});
