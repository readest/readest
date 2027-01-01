// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PageColorSettings from '@/app/reader/components/PageColorSettings';
import { saveViewSettings } from '@/helpers/settings';
import type { TranslationFunc } from '@/hooks/useTranslation';
import type { ViewSettings } from '@/types/book';
import ja from '../../../public/locales/ja/translation.json';

const { store, translate, appService } = vi.hoisted(() => ({
  store: { viewSettings: {} as Partial<ViewSettings>, format: 'PDF' },
  translate: { fn: (key: string) => key },
  appService: { supportsCanvasContext2DFilter: true },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => translate.fn }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService }) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookData: () => ({ isFixedLayout: true, book: { format: store.format } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: unknown) => unknown) =>
    select({ viewStates: {}, getViewSettings: () => store.viewSettings }),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));

const settings = () => <PageColorSettings bookKey='book-1' />;
const contrast = () => screen.getByRole<HTMLInputElement>('slider', { name: 'Contrast' });
const compareButton = () => screen.getByRole('button', { name: /Contrast/ });
const saved = () =>
  vi.mocked(saveViewSettings).mock.calls.map(([, book, ...change]) => [book, ...change]);

beforeEach(() => {
  store.format = 'PDF';
  store.viewSettings = { contrast: 150, applyThemeToPDF: false };
  vi.mocked(saveViewSettings).mockImplementation(async (_env, _bookKey, key, value) => {
    Object.assign(store.viewSettings, { [key]: value });
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  translate.fn = (key) => key;
  appService.supportsCanvasContext2DFilter = true;
});

describe('page colors of a PDF or a comic (#10217)', () => {
  it('saves the contrast with this book alone', () => {
    render(settings());
    expect([contrast().min, contrast().max, contrast().value]).toEqual(['50', '300', '150']);
    fireEvent.change(contrast(), { target: { value: 164 } });
    expect(saved()).toEqual([['book-1', 'contrast', 160, true, true]]);
  });

  it('saves Apply Theme Colors with this book alone', () => {
    render(settings());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Apply Theme Colors' }));
    expect(saved()).toEqual([['book-1', 'applyThemeToPDF', true, true, true]]);
  });

  // WebKit has no canvas filters to recolor a page with.
  it('has no Apply Theme Colors where the page cannot take them', () => {
    appService.supportsCanvasContext2DFilter = false;
    render(settings());
    expect(contrast()).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('uses the control context for Contrast in Japanese, where a theme has the name too', async () => {
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: 'ja',
      keySeparator: false,
      nsSeparator: false,
      interpolation: { escapeValue: false },
      resources: { ja: { translation: ja } },
    });
    translate.fn = ((key, options) =>
      i18n.t(key, { defaultValue: key, ...options })) as TranslationFunc;
    render(settings());
    expect(screen.getByRole('slider', { name: 'コントラスト' })).toBeTruthy();
  });
});

describe('contrast comparison (#9248)', () => {
  const compare = (view: ReturnType<typeof render>) => {
    fireEvent.click(compareButton());
    act(() => view.rerender(settings()));
  };

  it('switches between 100% and the last contrast', () => {
    const view = render(settings());
    expect(compareButton().title).toBe('Reset Contrast');
    compare(view);
    expect(contrast().getAttribute('aria-valuetext')).toBe('100%');
    expect(store.viewSettings.contrast).toBe(100);
    expect(compareButton().title).toBe('Contrast 150%');
    compare(view);
    expect(contrast().getAttribute('aria-valuetext')).toBe('150%');
    expect(store.viewSettings.contrast).toBe(150);
  });

  it('brings the last contrast back after the settings were closed', () => {
    compare(render(settings()));
    cleanup();
    render(settings());
    fireEvent.click(compareButton());
    expect(store.viewSettings.contrast).toBe(150);
  });

  it('has nothing to compare when the contrast was never changed', () => {
    store.viewSettings.contrast = 100;
    render(settings());
    expect(compareButton()).toHaveProperty('disabled', true);
    expect(compareButton().title).toBe('Reset Contrast');
  });
});
