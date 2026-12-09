// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import type { ReactElement } from 'react';
import { HIGHLIGHT_COLOR_HEX } from '@/services/constants';
import ThemeModeSelector from '@/components/settings/theme/ThemeModeSelector';
import ThemeColorSelector from '@/components/settings/theme/ThemeColorSelector';
import BackgroundTextureSelector from '@/components/settings/theme/BackgroundTextureSelector';
import HighlightColorsEditor from '@/components/settings/theme/HighlightColorsEditor';
import TTSHighlightStyleEditor from '@/components/settings/theme/TTSHighlightStyleEditor';

/**
 * Settings search opens a result on its panel and scrolls to the element carrying the
 * result's id (`data-setting-id`). These settings are components that are passed the id:
 * each must put it on the element it renders.
 */
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));

afterEach(cleanup);

const fn = () => vi.fn();
const cases: [string, ReactElement][] = [
  [
    'settings.color.themeMode',
    <ThemeModeSelector
      key='m'
      themeMode='auto'
      onThemeModeChange={fn()}
      data-setting-id='settings.color.themeMode'
    />,
  ],
  [
    'settings.color.themeColor',
    <ThemeColorSelector
      key='c'
      themes={[]}
      themeColor='default'
      isDarkMode={false}
      onThemeColorChange={fn()}
      onEditTheme={fn()}
      onCreateTheme={fn()}
      data-setting-id='settings.color.themeColor'
    />,
  ],
  [
    'settings.color.backgroundTexture',
    <BackgroundTextureSelector
      key='t'
      predefinedTextures={[]}
      customTextures={[]}
      scope='reader'
      onScopeChange={fn()}
      selectedTextureId='none'
      backgroundOpacity={0.6}
      backgroundSize='cover'
      onTextureSelect={fn()}
      onOpacityChange={fn()}
      onSizeChange={fn()}
      onImportImage={fn()}
      onDeleteTexture={fn()}
      data-setting-id='settings.color.backgroundTexture'
    />,
  ],
  [
    'settings.color.highlightColors',
    <HighlightColorsEditor
      key='h'
      customHighlightColors={HIGHLIGHT_COLOR_HEX}
      userHighlightColors={[]}
      defaultHighlightLabels={{}}
      highlightOpacity={0.3}
      onCustomHighlightColorsChange={fn()}
      onUserHighlightColorsChange={fn()}
      onDefaultHighlightLabelsChange={fn()}
      onOpacityChange={fn()}
      data-setting-id='settings.color.highlightColors'
    />,
  ],
  [
    'settings.tts.ttsHighlightStyle',
    <TTSHighlightStyleEditor
      key='s'
      granularity='word'
      style='highlight'
      color='#ffff00'
      customColors={[]}
      onGranularityChange={fn()}
      onStyleChange={fn()}
      onColorChange={fn()}
      onCustomColorsChange={fn()}
      data-setting-id='settings.tts.ttsHighlightStyle'
    />,
  ],
];

describe('settings search targets', () => {
  it.each(cases)('%s is on the rendered element', (id, element) => {
    const { container } = render(element);
    expect(container.querySelector(`[data-setting-id="${id}"]`)).not.toBeNull();
  });
});
