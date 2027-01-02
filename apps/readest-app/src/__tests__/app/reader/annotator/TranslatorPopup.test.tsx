// @vitest-environment happy-dom
/**
 * TranslatorPopup error reporting (#5823): a failed lookup must say why it
 * failed, not just "try again later", and must only blame a missing login
 * when the provider actually needs one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { TranslationProvider } from '@/services/translators/types';

afterEach(cleanup);

const mockTranslate = vi.fn();
const mockSaveViewSettings = vi.fn();
const mockSetSettings = vi.fn();
let mockViewSettings: { translateSourceLang?: string } = {};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {} }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => mockViewSettings }),
}));

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (...args: unknown[]) => mockSaveViewSettings(...args),
}));
let mockToken: string | null = 'readest-token';
let mockTranslator: Partial<TranslationProvider> = { name: 'azure', label: 'Azure Translator' };
// One array per test, not per render: the popup re-derives its provider list
// in an effect keyed on `translators`, so a fresh array every render would
// loop it.
let mockTranslators: Partial<TranslationProvider>[] = [mockTranslator];

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, values?: Record<string, string>) =>
    s.replace(/{{(\w+)}}/g, (_match, key: string) => values?.[key] ?? ''),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ token: mockToken }),
}));

// The mock tokens are not JWTs, so stand in for the premium check.
vi.mock('@/utils/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/access')>()),
  isCustomTranslatorAllowed: (token: string | null) => token === 'premium-token',
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { translateTargetLang: 'zh', translationProvider: 'azure' } },
    setSettings: mockSetSettings,
  }),
}));

vi.mock('@/hooks/useTranslator', () => ({
  useTranslator: () => ({
    translate: mockTranslate,
    translator: mockTranslator,
    translators: mockTranslators,
    loading: false,
  }),
}));

vi.mock('@/services/translators', () => ({
  getTranslators: () => mockTranslators,
  isTranslatorAvailable: () => true,
  getTranslatorDisplayLabel: (t: TranslationProvider, _hasToken: boolean, hasPremium: boolean) =>
    t.premiumRequired && !hasPremium ? `${t.label} (Premium)` : t.label,
}));

vi.mock('@/components/Popup', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const renderPopup = async () => {
  const { default: TranslatorPopup } = await import(
    '@/app/reader/components/annotator/TranslatorPopup'
  );
  return render(
    <TranslatorPopup
      bookKey='book-1'
      text='cohort'
      position={{ point: { x: 0, y: 0 } }}
      trianglePosition={{ point: { x: 0, y: 0 }, dir: 'up' }}
      popupWidth={300}
      popupHeight={200}
    />,
  );
};

describe('TranslatorPopup error reporting', () => {
  beforeEach(() => {
    mockTranslate.mockReset();
    mockToken = 'readest-token';
    mockTranslator = { name: 'azure', label: 'Azure Translator' };
    mockTranslators = [mockTranslator];
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('shows the provider error alongside the generic message', async () => {
    mockTranslate.mockRejectedValue(new Error('bing translate failed with status 400'));
    await renderPopup();

    expect(
      await screen.findByText('Unable to fetch the translation. Try again later.'),
    ).toBeTruthy();
    expect(screen.getByText('bing translate failed with status 400')).toBeTruthy();
  });

  it('does not ask a logged-out user to log in when the provider needs no login', async () => {
    mockToken = null;
    mockTranslate.mockRejectedValue(new Error('bing translate failed with status 500'));
    await renderPopup();

    expect(
      await screen.findByText('Unable to fetch the translation. Try again later.'),
    ).toBeTruthy();
    expect(screen.queryByText(/Please log in first/)).toBeNull();
    expect(screen.getByText('bing translate failed with status 500')).toBeTruthy();
  });

  it('asks for a login only when the provider requires one', async () => {
    mockToken = null;
    mockTranslator = { name: 'deepl', label: 'DeepL', authRequired: true };
    mockTranslators = [mockTranslator];
    mockTranslate.mockRejectedValue(new Error('Authentication token is required'));
    await renderPopup();

    expect(
      await screen.findByText(
        'Unable to fetch the translation. Please log in first and try again.',
      ),
    ).toBeTruthy();
  });
});

describe('TranslatorPopup provider switch', () => {
  beforeEach(() => {
    mockTranslate.mockReset();
    mockToken = 'readest-token';
    mockTranslator = { name: 'azure', label: 'Azure Translator' };
    mockTranslators = [mockTranslator, { name: 'yandex', label: 'Yandex Translate' }];
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  // #9057: the provider just left kept running, and its failure replaced the
  // new provider's translation whichever of the two finished first.
  it.each([
    'before',
    'after',
  ])('ignores the previous provider failing %s the new one answers', async (order) => {
    let failPrevious!: (reason: Error) => void;
    let answer!: (texts: string[]) => void;
    mockTranslate
      .mockReturnValueOnce(new Promise((_, reject) => (failPrevious = reject)))
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await renderPopup();

    fireEvent.change(screen.getAllByRole('combobox')[2]!, { target: { value: 'yandex' } });
    expect(mockTranslate).toHaveBeenCalledTimes(2);

    const fail = () => failPrevious(new Error('Failed to fetch (translate.googleapis.com)'));
    if (order === 'before') {
      await act(async () => fail());
      expect(screen.getByText('Loading...')).toBeTruthy();
      await act(async () => answer(['когорта']));
    } else {
      await act(async () => answer(['когорта']));
      await act(async () => fail());
    }

    expect(screen.getByText('когорта')).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  });
});

describe('TranslatorPopup translated text', () => {
  it.each([
    ['It&#39;ll be alright', "It'll be alright"],
    ['It&#x27;ll be alright', "It'll be alright"],
    ['It&apos;ll be &quot;alright&quot; &amp; fine', 'It\'ll be "alright" & fine'],
    ["It'll be alright", "It'll be alright"],
    ['Literal &amp;#39;', 'Literal &#39;'],
    ['&lt;b&gt;alright&lt;/b&gt;', '<b>alright</b>'],
    ['</textarea><img src=x onerror=alert(1)>', '</textarea><img src=x onerror=alert(1)>'],
  ])('displays %s as plain text', async (response, expected) => {
    mockTranslate.mockResolvedValue([response]);
    await renderPopup();

    const translated = await screen.findByText(expected);
    expect(translated.textContent).toBe(expected);
    expect(translated.childElementCount).toBe(0);
  });
});

describe('TranslatorPopup provider credit', () => {
  beforeEach(() => {
    mockToken = 'readest-token';
    mockTranslate.mockReset().mockResolvedValue(['译文']);
    mockTranslators = [
      { name: 'azure', label: 'Azure Translator' },
      { name: 'yandex', label: 'Yandex Translate' },
    ];
  });

  // The settings choose Azure; useTranslator uses another one when the chosen
  // one can't be used, such as DeepL past its daily quota.
  it.each([0, 1])('names the provider that translated (%i)', async (used) => {
    mockTranslator = mockTranslators[used]!;
    await renderPopup();

    expect(await screen.findByText(`Translated by ${mockTranslator.label}.`)).toBeTruthy();
    expect((screen.getAllByRole('combobox')[2] as HTMLSelectElement).value).toBe('azure');
  });
});

describe('TranslatorPopup text direction', () => {
  it('lets the source and translated paragraphs take their direction from their text', async () => {
    mockTranslate.mockResolvedValue(['שלום, עולם!']);
    await renderPopup();

    const translated = await screen.findByText('שלום, עולם!');
    expect(translated.getAttribute('dir')).toBe('auto');
    expect(screen.getByText('cohort').getAttribute('dir')).toBe('auto');
  });
});

describe('TranslatorPopup source language', () => {
  beforeEach(() => {
    mockViewSettings = {};
    mockSaveViewSettings.mockReset();
    mockSetSettings.mockReset();
    mockTranslate.mockResolvedValue(['translation']);
  });

  it('defaults to Auto Detect when the view has no saved source language', async () => {
    await renderPopup();
    expect((screen.getAllByRole('combobox')[0] as HTMLSelectElement).value).toBe('AUTO');
  });

  it('restores the source language when the popup is reopened', async () => {
    mockViewSettings = { translateSourceLang: 'fr' };
    const popup = await renderPopup();
    expect((screen.getAllByRole('combobox')[0] as HTMLSelectElement).value).toBe('fr');
    popup.unmount();
    await renderPopup();
    expect((screen.getAllByRole('combobox')[0] as HTMLSelectElement).value).toBe('fr');
  });

  it.each(['fr', 'AUTO'])('saves %s only to the current view', async (language) => {
    mockViewSettings = { translateSourceLang: 'de' };
    await renderPopup();
    fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: language } });
    expect(mockSaveViewSettings).toHaveBeenCalledWith(
      {},
      'book-1',
      'translateSourceLang',
      language,
      true,
      false,
    );
    expect(mockSetSettings).not.toHaveBeenCalled();
    expect((screen.getAllByRole('combobox')[0] as HTMLSelectElement).value).toBe(language);
  });
});

describe('TranslatorPopup provider list', () => {
  beforeEach(() => {
    mockTranslate.mockReset().mockResolvedValue(['译文']);
    mockTranslator = { name: 'azure', label: 'Azure Translator' };
    mockTranslators = [
      mockTranslator,
      { name: 'custom:x', label: 'Ollama', premiumRequired: true },
    ];
  });

  it('relabels custom translators when the session gains premium', async () => {
    mockToken = 'readest-token';
    const { rerender } = await renderPopup();
    expect(await screen.findByRole('option', { name: 'Ollama (Premium)' })).toBeTruthy();

    mockToken = 'premium-token';
    const { default: TranslatorPopup } = await import(
      '@/app/reader/components/annotator/TranslatorPopup'
    );
    rerender(
      <TranslatorPopup
        bookKey='book-1'
        text='cohort'
        position={{ point: { x: 0, y: 0 } }}
        trianglePosition={{ point: { x: 0, y: 0 }, dir: 'up' }}
        popupWidth={300}
        popupHeight={200}
      />,
    );
    expect(await screen.findByRole('option', { name: 'Ollama' })).toBeTruthy();
  });
});
