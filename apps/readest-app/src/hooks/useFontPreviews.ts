import { useEffect, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useEnv } from '@/context/EnvContext';
import { isTauriAppPlatform } from '@/services/environment';
import { useCustomFontStore } from '@/store/customFontStore';
import { createFontCSS, createFontFamily } from '@/styles/fonts';

/** The `font-family` that shows a font's name in the font itself. */
export const getFontNameFamily = (family: string, generic: string) =>
  `"preview ${family}", "${family}", ${generic}`;

/**
 * Lets the font lists show each font on this device in its own letters. A
 * browser would read and keep every whole file for that, over 1 GB in a folder
 * of large CJK fonts, so the app makes fonts with the letters of the names only
 * (font_preview.rs). Their families are named apart from the real ones: a book
 * needs more letters.
 */
export const useFontPreviews = () => {
  const { appService } = useEnv();
  const { fonts, folderFonts } = useCustomFontStore();
  const [css, setCss] = useState('');

  useEffect(() => {
    if (!appService || !isTauriAppPlatform()) return;
    let isLatest = true;
    const imported = fonts.filter((font) => !font.deletedAt && !font.unavailable);
    const inFolders = Object.values(folderFonts).flatMap((fonts) => fonts ?? []);
    const rules = [...imported, ...inFolders].map(async (font, i) => {
      const base = i < imported.length ? 'Fonts' : 'None';
      const url = convertFileSrc(await appService.resolveFilePath(font.path, base), 'fontpreview');
      const family = createFontFamily(font.family || font.name);
      const blobUrl = `${url}?text=${encodeURIComponent(family)}`;
      return createFontCSS({ ...font, family: `preview ${family}`, blobUrl });
    });
    void Promise.all(rules).then((rules) => {
      if (isLatest) setCss(rules.join(''));
    });
    return () => {
      isLatest = false;
    };
  }, [appService, fonts, folderFonts]);

  useEffect(() => {
    if (!css) return;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    return () => style.remove();
  }, [css]);
};
