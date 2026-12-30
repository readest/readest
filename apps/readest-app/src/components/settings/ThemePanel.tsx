import React, { useState, useEffect } from 'react';
import {
  applyCustomTheme,
  CustomTheme,
  customThemeToTheme,
  Theme,
  themes,
  ThemeScope,
} from '@/styles/themes';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { resolveThemeIsDarkMode } from '@/utils/ambientLight';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useResetViewSettings } from '@/hooks/useResetSettings';
import { useCustomTextureStore } from '@/store/customTextureStore';
import { queueReplicaBinaryUpload } from '@/services/sync/replicaBinaryUpload';
import {
  BackgroundTextureScope,
  getBackgroundTextureSettings,
  getLibraryViewSettings,
  saveSysSettings,
  saveViewSettings,
} from '@/helpers/settings';
import { useBackgroundTexture } from '@/hooks/useBackgroundTexture';
import { manageSyntaxHighlighting } from '@/utils/highlightjs';
import { refreshViewDialogueHighlight } from '@/utils/dialogueHighlight';
import { SettingsPanelPanelProp } from './SettingsDialog';
import { useFileSelector } from '@/hooks/useFileSelector';
import { PREDEFINED_TEXTURES } from '@/styles/textures';
import { useAtmosphereStore } from '@/store/atmosphereStore';
import { DefaultHighlightColor, HighlightColor, UserHighlightColor } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import clsx from 'clsx';
import { ScopeSwitch, SectionTitle, SettingLabel } from './primitives';
import { HIGHLIGHT_COLOR_HEX } from '@/services/constants';
import ThemeEditor from './theme/ThemeEditor';
import ThemeModeSelector from './theme/ThemeModeSelector';
import ThemeColorSelector from './theme/ThemeColorSelector';
import BackgroundTextureSelector from './theme/BackgroundTextureSelector';
import HighlightColorsEditor from './theme/HighlightColorsEditor';
import CodeHighlightingSettings from './theme/CodeHighlightingSettings';
import DialogueHighlightSettings from './theme/DialogueHighlightSettings';
import ReadingRulerSettings from './theme/ReadingRulerSettings';
import { Toggle } from '../primitives/toggle';

const ThemePanel: React.FC<SettingsPanelPanelProp> = ({ bookKey, onRegisterReset }) => {
  const _ = useTranslation();
  const {
    isDarkMode,
    systemIsDarkMode,
    ambientIsDarkMode,
    getScopedTheme,
    setScopedThemeMode,
    setScopedThemeColor,
    resetThemeScopes,
    saveCustomTheme,
  } = useThemeStore();
  const { envConfig, appService } = useEnv();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { getView, getViewSettings } = useReaderStore();
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;
  const isPDF =
    !!bookKey && useBookDataStore.getState().getBookData(bookKey)?.book?.format === 'PDF';

  // The Background Image picker edits one of two scopes (issue #5306): the
  // library's own texture (#4743 fields, per-field fallback to reader/global)
  // or the reader's. The scope defaults to the page the dialog was opened
  // from but is switchable in place, so either can be edited from anywhere.
  const isLibraryContext = !bookKey;
  const [textureScope, setTextureScope] = useState<BackgroundTextureScope>(
    isLibraryContext ? 'library' : 'reader',
  );
  // Theme Mode and Theme Color share one scope switch (issue #5945): picking
  // a value here is what decouples the library from the reader, so the two
  // halves of "the theme" must never be editable for different pages at once.
  const [themeScope, setThemeScope] = useState<ThemeScope>(isLibraryContext ? 'library' : 'reader');
  const { themeMode, themeColor } = getScopedTheme(themeScope);
  // Swatches preview the scope being EDITED, which is not always the scope
  // on screen — picking a library color from inside a dark reader has to
  // show the library's light swatches.
  const scopedIsDarkMode = resolveThemeIsDarkMode(themeMode, systemIsDarkMode, ambientIsDarkMode);

  const currentBackground = getBackgroundTextureSettings(
    textureScope,
    settings,
    bookKey ? viewSettings : undefined,
  );
  const currentTextureId = currentBackground.backgroundTextureId;
  const currentBackgroundOpacity = currentBackground.backgroundOpacity;
  const currentBackgroundSize = currentBackground.backgroundSize;

  const [invertImgColorInDark, setInvertImgColorInDark] = useState(
    viewSettings.invertImgColorInDark,
  );
  const [transparentImageBackground, setTransparentImageBackground] = useState(
    !!viewSettings.transparentImageBackground,
  );
  const [editTheme, setEditTheme] = useState<CustomTheme | null>(null);
  const [customThemes, setCustomThemes] = useState<Theme[]>([]);
  const [showCustomThemeEditor, setShowCustomThemeEditor] = useState(false);
  const [overrideColor, setOverrideColor] = useState(viewSettings.overrideColor);
  const [codeHighlighting, setcodeHighlighting] = useState(viewSettings.codeHighlighting);
  const [codeLanguage, setCodeLanguage] = useState(viewSettings.codeLanguage);
  const [dialogueHighlight, setDialogueHighlight] = useState(viewSettings.dialogueHighlight);
  const [dialogueHighlightCustomColor, setDialogueHighlightCustomColor] = useState(
    viewSettings.dialogueHighlightCustomColor,
  );
  const [dialogueHighlightColor, setDialogueHighlightColor] = useState(
    viewSettings.dialogueHighlightColor,
  );
  const [dialogueHighlightTextColor, setDialogueHighlightTextColor] = useState(
    viewSettings.dialogueHighlightTextColor,
  );
  const [dialogueHighlightCustomTextColor, setDialogueHighlightCustomTextColor] = useState(
    viewSettings.dialogueHighlightCustomTextColor,
  );
  const [dialogueHighlightItalic, setDialogueHighlightItalic] = useState(
    viewSettings.dialogueHighlightItalic,
  );
  const [dialogueHighlightWeight, setDialogueHighlightWeight] = useState(
    viewSettings.dialogueHighlightWeight ?? 'normal',
  );
  const [selectedTextureId, setSelectedTextureId] = useState(currentTextureId);
  const [backgroundOpacity, setBackgroundOpacity] = useState(currentBackgroundOpacity);
  const [backgroundSize, setBackgroundSize] = useState(currentBackgroundSize);
  const [highlightOpacity, setHighlightOpacity] = useState(viewSettings.highlightOpacity ?? 0.3);
  const [customHighlightColors, setCustomHighlightColors] = useState(
    settings.globalReadSettings.customHighlightColors,
  );
  const [userHighlightColors, setUserHighlightColors] = useState<UserHighlightColor[]>(
    settings.globalReadSettings.userHighlightColors ?? [],
  );
  const [defaultHighlightLabels, setDefaultHighlightLabels] = useState<
    Partial<Record<DefaultHighlightColor, string>>
  >(settings.globalReadSettings.defaultHighlightLabels ?? {});

  const [readingRulerEnabled, setReadingRulerEnabled] = useState(viewSettings.readingRulerEnabled);
  const [readingRulerLines, setReadingRulerLines] = useState(viewSettings.readingRulerLines);
  const [readingRulerOpacity, setReadingRulerOpacity] = useState(viewSettings.readingRulerOpacity);
  const [readingRulerColor, setReadingRulerColor] = useState(viewSettings.readingRulerColor);
  const [readingRulerStyle, setReadingRulerStyle] = useState(
    viewSettings.readingRulerStyle ?? 'band',
  );
  const [readingRulerLineColor, setReadingRulerLineColor] = useState(
    viewSettings.readingRulerLineColor ?? '#808080',
  );
  const [readingRulerLineThickness, setReadingRulerLineThickness] = useState(
    viewSettings.readingRulerLineThickness ?? 2,
  );

  const {
    textures: customTextures,
    addTexture,
    loadTexture,
    removeTexture,
    loadCustomTextures,
    saveCustomTextures,
  } = useCustomTextureStore();
  const resetToDefaults = useResetViewSettings();
  const { selectFiles } = useFileSelector(appService, _);
  const { applyBackgroundTexture } = useBackgroundTexture();
  const { activate: activateAtmosphere, deactivate: deactivateAtmosphere } = useAtmosphereStore();

  const handleReset = () => {
    resetToDefaults({
      overrideColor: setOverrideColor,
      invertImgColorInDark: setInvertImgColorInDark,
      transparentImageBackground: setTransparentImageBackground,
      highlightOpacity: setHighlightOpacity,
      codeHighlighting: setcodeHighlighting,
      codeLanguage: setCodeLanguage,
      dialogueHighlight: setDialogueHighlight,
      dialogueHighlightCustomColor: setDialogueHighlightCustomColor,
      dialogueHighlightColor: setDialogueHighlightColor,
      dialogueHighlightCustomTextColor: setDialogueHighlightCustomTextColor,
      dialogueHighlightTextColor: setDialogueHighlightTextColor,
      dialogueHighlightItalic: setDialogueHighlightItalic,
      dialogueHighlightWeight: setDialogueHighlightWeight,
      readingRulerEnabled: setReadingRulerEnabled,
      readingRulerLines: setReadingRulerLines,
      readingRulerOpacity: setReadingRulerOpacity,
      readingRulerStyle: setReadingRulerStyle,
      readingRulerLineColor: setReadingRulerLineColor,
      readingRulerLineThickness: setReadingRulerLineThickness,
    });
    resetThemeScopes();
    setSelectedTextureId('none');
    setBackgroundOpacity(0.6);
    setBackgroundSize('cover');
    setCustomHighlightColors(HIGHLIGHT_COLOR_HEX);
    setUserHighlightColors([]);
    setDefaultHighlightLabels({});
    deactivateAtmosphere();
  };

  const handleTextureSelect = (id: string) => {
    setSelectedTextureId(id);
    const isAnimated = PREDEFINED_TEXTURES.some((t) => t.id === id && t.animated);
    if (isAnimated) {
      activateAtmosphere();
    } else {
      deactivateAtmosphere();
    }
  };

  const handleScopeChange = (scope: BackgroundTextureScope) => {
    if (scope === textureScope) return;
    // Re-seed the editing state from the new scope's stored values; the
    // equality guards in the save effects keep this from writing anything,
    // and bypassing handleTextureSelect keeps atmosphere activation a
    // click-only side effect.
    const next = getBackgroundTextureSettings(scope, settings, bookKey ? viewSettings : undefined);
    setTextureScope(scope);
    setSelectedTextureId(next.backgroundTextureId);
    setBackgroundOpacity(next.backgroundOpacity);
    setBackgroundSize(next.backgroundSize);
  };

  useEffect(() => {
    onRegisterReset(handleReset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    loadCustomTextures(envConfig);
  }, [loadCustomTextures, envConfig]);

  useEffect(() => {
    if (invertImgColorInDark === viewSettings.invertImgColorInDark) return;
    saveViewSettings(envConfig, bookKey, 'invertImgColorInDark', invertImgColorInDark);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invertImgColorInDark]);

  useEffect(() => {
    if (transparentImageBackground === !!viewSettings.transparentImageBackground) return;
    saveViewSettings(envConfig, bookKey, 'transparentImageBackground', transparentImageBackground);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transparentImageBackground]);

  useEffect(() => {
    if (overrideColor === viewSettings.overrideColor) return;
    saveViewSettings(envConfig, bookKey, 'overrideColor', overrideColor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overrideColor]);

  useEffect(() => {
    if (highlightOpacity === viewSettings.highlightOpacity) return;
    saveViewSettings(envConfig, bookKey, 'highlightOpacity', highlightOpacity);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightOpacity]);

  useEffect(() => {
    let update = false;
    if (codeHighlighting !== viewSettings.codeHighlighting) {
      saveViewSettings(envConfig, bookKey, 'codeHighlighting', codeHighlighting);
      update = true;
    }
    if (codeLanguage !== viewSettings.codeLanguage) {
      saveViewSettings(envConfig, bookKey, 'codeLanguage', codeLanguage);
      update = true;
    }
    if (!update) return;
    const view = getView(bookKey);
    if (!view) return;
    const docs = view.renderer.getContents();
    docs.forEach(({ doc }) => manageSyntaxHighlighting(doc, viewSettings));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeHighlighting, codeLanguage]);

  // Re-wrap dialogue marks in every view affected by the save: global
  // settings fan out to all open books via saveViewSettings, and the library
  // dialog carries an empty bookKey, so refreshing only the current view
  // would leave stale or missing spans elsewhere. Each view keeps its own
  // (possibly per-book) settings, hence the per-key lookup.
  const refreshDialogueMarks = () => {
    const { bookKeys, getView, getViewSettings } = useReaderStore.getState();
    const isGlobal = getViewSettings(bookKey)?.isGlobal ?? true;
    const keys = isGlobal ? bookKeys : bookKey ? [bookKey] : [];
    const { getConfig } = useBookDataStore.getState();
    const { getSearchNavState } = useSidebarStore.getState();
    keys.forEach((key) => {
      const vs = getViewSettings(key);
      const view = getView(key);
      if (!vs || !view) return;
      refreshViewDialogueHighlight(
        view,
        vs,
        getConfig(key)?.booknotes ?? [],
        getSearchNavState(key).searchResults,
      );
    });
  };

  useEffect(() => {
    if (dialogueHighlight === viewSettings.dialogueHighlight) return;
    // A global save reaches the open books one at a time; refresh once every
    // view has the new setting.
    saveViewSettings(envConfig, bookKey, 'dialogueHighlight', dialogueHighlight).then(
      refreshDialogueMarks,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialogueHighlight]);

  useEffect(() => {
    // Capture before the saves below mutate viewSettings in place.
    const customTextColorChanged =
      dialogueHighlightCustomTextColor !== viewSettings.dialogueHighlightCustomTextColor;
    const weightChanged =
      dialogueHighlightWeight !== (viewSettings.dialogueHighlightWeight ?? 'normal');
    const saves: Promise<void>[] = [];
    if (weightChanged) {
      saves.push(
        saveViewSettings(envConfig, bookKey, 'dialogueHighlightWeight', dialogueHighlightWeight),
      );
    }
    if (dialogueHighlightCustomColor !== viewSettings.dialogueHighlightCustomColor) {
      saves.push(
        saveViewSettings(
          envConfig,
          bookKey,
          'dialogueHighlightCustomColor',
          dialogueHighlightCustomColor,
        ),
      );
    }
    if (dialogueHighlightColor !== viewSettings.dialogueHighlightColor) {
      saves.push(
        saveViewSettings(envConfig, bookKey, 'dialogueHighlightColor', dialogueHighlightColor),
      );
    }
    if (viewSettings.dialogueHighlightCustomTextColor !== dialogueHighlightCustomTextColor) {
      saves.push(
        saveViewSettings(
          envConfig,
          bookKey,
          'dialogueHighlightCustomTextColor',
          dialogueHighlightCustomTextColor,
        ),
      );
    }
    if (viewSettings.dialogueHighlightItalic !== dialogueHighlightItalic) {
      saves.push(
        saveViewSettings(envConfig, bookKey, 'dialogueHighlightItalic', dialogueHighlightItalic),
      );
    }
    if (viewSettings.dialogueHighlightTextColor !== dialogueHighlightTextColor) {
      saves.push(
        saveViewSettings(
          envConfig,
          bookKey,
          'dialogueHighlightTextColor',
          dialogueHighlightTextColor,
        ),
      );
    }
    // Recoloring is pure CSS (getStyles reads these fields), so the saved
    // viewSettings refresh via saveViewSettings -> setStyles is enough when
    // the background is on and spans are guaranteed present. With the
    // background off, spans may not exist yet (text color or weight just
    // enabled marking), so re-wrap on those transitions, not on every
    // color-picker tick, since each run clears and rewrites every document.
    // Wait for every save so each open book has the new settings first.
    if (!dialogueHighlight && (customTextColorChanged || weightChanged)) {
      Promise.all(saves).then(refreshDialogueMarks);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    dialogueHighlightCustomColor,
    dialogueHighlightColor,
    dialogueHighlightCustomTextColor,
    dialogueHighlightTextColor,
    dialogueHighlightItalic,
    dialogueHighlightWeight,
  ]);

  useEffect(() => {
    if (selectedTextureId === currentTextureId) return;
    if (textureScope === 'library') {
      saveSysSettings(envConfig, 'libraryBackgroundTextureId', selectedTextureId);
    } else {
      saveViewSettings(envConfig, bookKey, 'backgroundTextureId', selectedTextureId);
    }
    applyPageBackgroundTexture();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTextureId]);

  useEffect(() => {
    if (backgroundOpacity === currentBackgroundOpacity) return;
    if (textureScope === 'library') {
      saveSysSettings(envConfig, 'libraryBackgroundOpacity', backgroundOpacity);
    } else {
      saveViewSettings(envConfig, bookKey, 'backgroundOpacity', backgroundOpacity);
    }
    applyPageBackgroundTexture();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backgroundOpacity]);

  useEffect(() => {
    if (backgroundSize === currentBackgroundSize) return;
    if (textureScope === 'library') {
      saveSysSettings(envConfig, 'libraryBackgroundSize', backgroundSize);
    } else {
      saveViewSettings(envConfig, bookKey, 'backgroundSize', backgroundSize);
    }
    applyPageBackgroundTexture();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backgroundSize]);

  useEffect(() => {
    if (readingRulerEnabled === viewSettings.readingRulerEnabled) return;
    saveViewSettings(envConfig, bookKey, 'readingRulerEnabled', readingRulerEnabled, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingRulerEnabled]);

  useEffect(() => {
    if (readingRulerLines === viewSettings.readingRulerLines) return;
    saveViewSettings(envConfig, bookKey, 'readingRulerLines', readingRulerLines, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingRulerLines]);

  useEffect(() => {
    if (readingRulerOpacity === viewSettings.readingRulerOpacity) return;
    saveViewSettings(envConfig, bookKey, 'readingRulerOpacity', readingRulerOpacity, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingRulerOpacity]);

  useEffect(() => {
    if (readingRulerColor === viewSettings.readingRulerColor) return;
    saveViewSettings(envConfig, bookKey, 'readingRulerColor', readingRulerColor, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingRulerColor]);

  useEffect(() => {
    if (readingRulerStyle === (viewSettings.readingRulerStyle ?? 'band')) return;
    saveViewSettings(envConfig, bookKey, 'readingRulerStyle', readingRulerStyle, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingRulerStyle]);

  useEffect(() => {
    if (readingRulerLineColor === (viewSettings.readingRulerLineColor ?? '#808080')) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'readingRulerLineColor',
      readingRulerLineColor,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingRulerLineColor]);

  useEffect(() => {
    if (readingRulerLineThickness === (viewSettings.readingRulerLineThickness ?? 2)) return;
    saveViewSettings(
      envConfig,
      bookKey,
      'readingRulerLineThickness',
      readingRulerLineThickness,
      false,
      false,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingRulerLineThickness]);

  // Re-apply the CURRENT page's resolved texture rather than the edited
  // values: editing the other page's scope must not repaint this page (the
  // shared #background-texture style element belongs to the mounted page,
  // #4743). When the library still inherits the reader value, its resolved
  // look follows reader edits live, which getLibraryViewSettings captures.
  const applyPageBackgroundTexture = () => {
    if (isLibraryContext) {
      applyBackgroundTexture(
        envConfig,
        getLibraryViewSettings(useSettingsStore.getState().settings),
      );
    } else if (textureScope === 'reader') {
      applyBackgroundTexture(envConfig, {
        ...viewSettings,
        backgroundTextureId: selectedTextureId,
        backgroundOpacity,
        backgroundSize,
      });
    }
  };

  useEffect(() => {
    const customThemes = settings.globalReadSettings.customThemes ?? [];
    setCustomThemes(customThemes.map(customThemeToTheme));
  }, [settings]);

  const handleSaveCustomTheme = (customTheme: CustomTheme) => {
    applyCustomTheme(customTheme);
    saveCustomTheme(envConfig, settings, customTheme);
    setSettings({ ...settings });
    setScopedThemeColor(themeScope, customTheme.name);
    setShowCustomThemeEditor(false);
  };

  const handleDeleteCustomTheme = (customTheme: CustomTheme) => {
    saveCustomTheme(envConfig, settings, customTheme, true);
    setSettings({ ...settings });
    setScopedThemeColor(themeScope, 'default');
    setShowCustomThemeEditor(false);
  };

  const handleEditTheme = (name: string) => {
    const customTheme = settings.globalReadSettings.customThemes.find((t) => t.name === name);
    if (customTheme) {
      setEditTheme(customTheme);
      setShowCustomThemeEditor(true);
    }
  };

  const handleImportImage = () => {
    selectFiles({ type: 'images', multiple: true }).then(async (result) => {
      if (result.error || result.files.length === 0) return;
      for (const selectedFile of result.files) {
        const textureInfo = await appService?.importImage(selectedFile.path || selectedFile.file);
        if (!textureInfo) continue;

        const customTexture = addTexture(textureInfo.path, {
          name: textureInfo.name,
          contentId: textureInfo.contentId,
          bundleDir: textureInfo.bundleDir,
          byteSize: textureInfo.byteSize,
        });
        // Save before the next await: a sync pull reloads the store from
        // settings and can land mid-import, dropping unsaved images (#7671).
        saveCustomTextures(envConfig);
        if (customTexture && !customTexture.error) {
          await loadTexture(envConfig, customTexture.id);
          if (appService) void queueReplicaBinaryUpload('texture', customTexture, appService);
        }
      }
    });
  };

  const handleDeleteCustomTexture = (textureId: string) => {
    const texture = customTextures.find((t) => t.id === textureId);
    if (removeTexture(textureId) && texture) appService?.deleteImage(texture);
    const updatedTextures = customTextures.filter((t) => t.id !== textureId);

    settings.customTextures = updatedTextures;
    setSettings(settings);

    if (selectedTextureId === textureId) {
      setSelectedTextureId('none');
    }
    saveCustomTextures(envConfig);
  };

  const saveHighlightSettings = (patch: Partial<SystemSettings['globalReadSettings']>) => {
    const { settings: current } = useSettingsStore.getState();
    // Account sync publishes when the settings reference changes.
    const next = {
      ...current,
      globalReadSettings: { ...current.globalReadSettings, ...patch },
    };
    setSettings(next);
    void saveSettings(envConfig, next);
  };

  const handleCustomHighlightColorsChange = (colors: Record<HighlightColor, string>) => {
    setCustomHighlightColors(colors);
    saveHighlightSettings({ customHighlightColors: colors });
  };

  const handleUserHighlightColorsChange = (colors: UserHighlightColor[]) => {
    setUserHighlightColors(colors);
    saveHighlightSettings({ userHighlightColors: colors });
  };

  const handleDefaultHighlightLabelsChange = (
    labels: Partial<Record<DefaultHighlightColor, string>>,
  ) => {
    setDefaultHighlightLabels(labels);
    saveHighlightSettings({ defaultHighlightLabels: labels });
  };

  return (
    // In editor mode the ThemeEditor owns its own top spacing (mt-6) and pins a
    // sticky Save/Cancel footer to the scroll bottom. Dropping the wrapper's
    // bottom margin here removes the gap between the editor's bottom edge and
    // the scroll viewport, so the footer sits flush with no bottom gap and no
    // upward jump when scrolled to the end.
    <div className={clsx('w-full', showCustomThemeEditor ? '' : 'my-4 space-y-6')}>
      {showCustomThemeEditor ? (
        <ThemeEditor
          customTheme={editTheme}
          onSave={handleSaveCustomTheme}
          onDelete={handleDeleteCustomTheme}
          onCancel={() => setShowCustomThemeEditor(false)}
        />
      ) : (
        <>
          <div className='space-y-6'>
            <div className='mb-2 flex items-center justify-between gap-2'>
              <SectionTitle>{_('Theme')}</SectionTitle>
              <ScopeSwitch label={_('Theme')} scope={themeScope} onScopeChange={setThemeScope} />
            </div>
            <ThemeModeSelector
              themeMode={themeMode}
              onThemeModeChange={(mode) => setScopedThemeMode(themeScope, mode)}
              hasAmbientLightSensor={!!appService?.hasAmbientLightSensor}
              data-setting-id='settings.color.themeMode'
            />
            <ThemeColorSelector
              themes={themes.concat(customThemes)}
              themeColor={themeColor}
              isDarkMode={scopedIsDarkMode}
              onThemeColorChange={(color) => setScopedThemeColor(themeScope, color)}
              onEditTheme={handleEditTheme}
              onCreateTheme={() => setShowCustomThemeEditor(true)}
              data-setting-id='settings.color.themeColor'
            />
          </div>

          <label
            data-setting-id='settings.color.invertImageInDarkMode'
            className={clsx(
              'flex items-center justify-between px-4',
              !isDarkMode && 'cursor-not-allowed opacity-50',
              isDarkMode && 'cursor-pointer',
            )}
          >
            <SettingLabel>{_('Invert Image In Dark Mode')}</SettingLabel>
            <Toggle
              checked={invertImgColorInDark}
              disabled={!isDarkMode}
              onChange={() => setInvertImgColorInDark(!invertImgColorInDark)}
            />
          </label>

          <label
            data-setting-id='settings.color.transparentImageBackground'
            className={clsx(
              'flex items-center justify-between px-4',
              isPDF ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
            )}
          >
            <SettingLabel>{_('Transparent Image Background')}</SettingLabel>
            <Toggle
              checked={transparentImageBackground}
              disabled={isPDF}
              onChange={() => setTransparentImageBackground(!transparentImageBackground)}
            />
          </label>

          <label
            data-setting-id='settings.color.overrideBookColor'
            className='flex cursor-pointer items-center justify-between px-4'
          >
            <SettingLabel>{_('Override Book Color')}</SettingLabel>
            <Toggle checked={overrideColor} onChange={() => setOverrideColor(!overrideColor)} />
          </label>

          <BackgroundTextureSelector
            predefinedTextures={PREDEFINED_TEXTURES}
            customTextures={customTextures.filter((t) => !t.deletedAt)}
            scope={textureScope}
            onScopeChange={handleScopeChange}
            selectedTextureId={selectedTextureId}
            backgroundOpacity={backgroundOpacity}
            backgroundSize={backgroundSize}
            onTextureSelect={handleTextureSelect}
            onOpacityChange={setBackgroundOpacity}
            onSizeChange={setBackgroundSize}
            onImportImage={handleImportImage}
            onDeleteTexture={handleDeleteCustomTexture}
            data-setting-id='settings.color.backgroundTexture'
          />

          <HighlightColorsEditor
            customHighlightColors={customHighlightColors}
            userHighlightColors={userHighlightColors}
            defaultHighlightLabels={defaultHighlightLabels}
            highlightOpacity={highlightOpacity}
            onCustomHighlightColorsChange={handleCustomHighlightColorsChange}
            onUserHighlightColorsChange={handleUserHighlightColorsChange}
            onDefaultHighlightLabelsChange={handleDefaultHighlightLabelsChange}
            onOpacityChange={setHighlightOpacity}
            data-setting-id='settings.color.highlightColors'
          />

          <ReadingRulerSettings
            enabled={readingRulerEnabled}
            lines={readingRulerLines}
            opacity={readingRulerOpacity}
            color={readingRulerColor}
            rulerStyle={readingRulerStyle}
            lineColor={readingRulerLineColor}
            lineThickness={readingRulerLineThickness}
            onStyleChange={setReadingRulerStyle}
            onLineColorChange={setReadingRulerLineColor}
            onLineThicknessChange={setReadingRulerLineThickness}
            onEnabledChange={setReadingRulerEnabled}
            onLinesChange={setReadingRulerLines}
            onOpacityChange={setReadingRulerOpacity}
            onColorChange={setReadingRulerColor}
            data-setting-id='settings.color.readingRuler'
          />

          <CodeHighlightingSettings
            codeHighlighting={codeHighlighting}
            codeLanguage={codeLanguage}
            onToggle={setcodeHighlighting}
            onLanguageChange={setCodeLanguage}
            data-setting-id='settings.color.codeHighlighting'
          />

          <DialogueHighlightSettings
            dialogueHighlight={dialogueHighlight}
            customBackground={dialogueHighlightCustomColor}
            backgroundColor={dialogueHighlightColor}
            customTextColor={dialogueHighlightCustomTextColor}
            textColor={dialogueHighlightTextColor}
            onToggle={setDialogueHighlight}
            onCustomBackgroundToggle={setDialogueHighlightCustomColor}
            onBackgroundColorChange={setDialogueHighlightColor}
            onCustomTextColorToggle={setDialogueHighlightCustomTextColor}
            italic={dialogueHighlightItalic}
            weight={dialogueHighlightWeight}
            onWeightChange={setDialogueHighlightWeight}
            onTextColorChange={setDialogueHighlightTextColor}
            onItalicToggle={setDialogueHighlightItalic}
            data-setting-id='settings.color.dialogueHighlight'
          />
        </>
      )}
    </div>
  );
};

export default ThemePanel;
