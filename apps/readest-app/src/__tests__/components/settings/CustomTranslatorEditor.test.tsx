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
const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

const onDevice = vi.hoisted(() => ({ supported: false }));
vi.mock('@/services/translators/custom/onDevice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/translators/custom/onDevice')>()),
  isOnDeviceLLMSupported: () => onDevice.supported,
  prepareOnDevice: async () => {
    throw new Error('asked on this device');
  },
}));
vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/bridge')>()),
  getOnDeviceLLMStatus: async () => ({ available: true }),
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

describe('the advanced fields of an AI service', () => {
  const edit = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const open = (translator: CustomTranslator) => {
    useCustomTranslatorStore.setState({ translators: [translator] });
    render(
      <CustomTranslatorEditor
        translator={translator}
        parentLabel=''
        targetLang='en'
        onBack={() => {}}
      />,
    );
  };
  const stored = () => useCustomTranslatorStore.getState().translators[0]!;

  it('are used by Test and Fetch Models, and saved', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 401 }));
    open(own('first'));
    edit('Custom Headers (optional)', 'x-session: {{session}}');
    edit('Extra Request Fields (optional)', '{"top_p": 0.5}');
    press('Test');
    await screen.findByText('Unauthorized');
    press('Fetch Models');
    await screen.findByText(/Failed to fetch models/);
    const [test, models] = fetchMock.mock.calls.map(([, init]) => init as RequestInit);
    for (const init of [test!, models!]) {
      expect(new Headers(init.headers).get('x-session')).toMatch(
        /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
      );
    }
    expect(JSON.parse(test!.body as string)).toMatchObject({ top_p: 0.5 });
    press('Save');
    expect(stored()).toMatchObject({
      customHeaders: { 'x-session': '{{session}}' },
      extraBody: '{"top_p": 0.5}',
    });
  });

  it('are not saved while one is wrong', () => {
    open(own('first'));
    edit('Extra Request Fields (optional)', 'top_p: 0.5');
    press('Save');
    expect(screen.getByText('Extra request fields must be a JSON object')).toBeTruthy();
    expect(stored()).toEqual(own('first'));
  });

  it('do not stop a test of Apple Intelligence, which hides them', async () => {
    onDevice.supported = true;
    render(<CustomTranslatorEditor parentLabel='' targetLang='en' onBack={() => {}} />);
    edit('Extra Request Fields (optional)', '{');
    fireEvent.change(await screen.findByLabelText('Type'), {
      target: { value: 'apple-intelligence' },
    });
    press('Test');
    expect(await screen.findByText('asked on this device')).toBeTruthy();
    onDevice.supported = false;
  });

  it('are not offered for DeepL, which takes neither', () => {
    render(
      <CustomTranslatorEditor newType='deepl' parentLabel='' targetLang='en' onBack={() => {}} />,
    );
    expect(screen.queryByLabelText('Custom Headers (optional)')).toBeNull();
    expect(screen.queryByLabelText('Extra Request Fields (optional)')).toBeNull();
  });
});
