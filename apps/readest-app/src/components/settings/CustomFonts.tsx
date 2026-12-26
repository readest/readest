import clsx from 'clsx';
import React, { useRef, useState } from 'react';
import { MdLink, MdLinkOff, MdAdd, MdDelete, MdOutlineCloudDownload } from 'react-icons/md';
import { IoMdCloseCircleOutline } from 'react-icons/io';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useTransferStore } from '@/store/transferStore';
import { useFileSelector } from '@/hooks/useFileSelector';
import { useSaveFontLinks } from '@/hooks/useCustomFonts';
import { saveViewSettings } from '@/helpers/settings';
import { CustomFont, mountCustomFont } from '@/styles/fonts';
import {
  queueReplicaBinaryDownload,
  queueReplicaBinaryUpload,
} from '@/services/sync/replicaBinaryUpload';
import { runFileFontDownload } from '@/services/sync/file/runLibrarySync';
import { normalizeFilePathForIndex } from '@/services/bookService';
import { eventDispatcher } from '@/utils/event';
import { Tips } from './primitives';
import { useSettingsSubPageBack } from './settingsSubPageBack';

interface CustomFontsProps {
  bookKey: string;
  onBack: () => void;
}

type FontFamily = {
  name: string;
  fonts: CustomFont[];
};

const FontAction = ({
  icon: Icon,
  children,
  ...props
}: React.ComponentProps<'button'> & { icon: React.ElementType }) => (
  <button
    type='button'
    {...props}
    className={clsx(
      'bg-base-100 eink-bordered group flex min-h-12 items-center justify-center gap-2 rounded-2xl px-2',
      'border-base-200 hover:border-base-300 hover:bg-base-300/40 border',
      'text-base-content text-sm font-medium disabled:opacity-50',
      'motion-safe:transition-colors motion-safe:duration-150',
      'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
    )}
  >
    <span
      className={clsx(
        'eink-inverted flex h-5 w-5 shrink-0 items-center justify-center rounded-full',
        'bg-base-200 text-base-content/60',
        'motion-safe:transition-colors motion-safe:duration-150',
        'group-hover:bg-base-content group-hover:text-base-100',
      )}
    >
      <Icon aria-hidden='true' className='h-3.5 w-3.5' />
    </span>
    <span className='wrap-anywhere'>{children}</span>
  </button>
);

const CustomFonts: React.FC<CustomFontsProps> = ({ bookKey, onBack }) => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  // Escape and Android Back take the breadcrumb's way out, back to the Font
  // panel, instead of closing Settings (this page has no SubPageHeader).
  useSettingsSubPageBack(onBack);
  const { settings } = useSettingsStore();
  const {
    fonts: customFonts,
    linkedFonts,
    savingLinks,
    addFont,
    loadFont,
    removeFont,
    getAvailableFonts,
    saveCustomFonts,
  } = useCustomFontStore();
  const { getViewSettings } = useReaderStore();
  const { getReplicaTransfer } = useTransferStore();
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;
  const [isDeleteMode, setIsDeleteMode] = useState(false);
  // null = idle, true = importing (spinner), { family } = done importing (show font name).
  // The card stays mounted throughout — only its content changes.
  const [importingFont, setImportingFont] = useState<true | { family: string } | null>(null);
  // A file sync backend downloads in place, outside the transfer queue: the
  // spinner belongs to the pick that started the download.
  const [fileDownload, setFileDownload] = useState<{ family: string; selection: number } | null>(
    null,
  );
  const latestSelection = useRef(0);

  const { selectFiles } = useFileSelector(appService, _);

  const currentDefaultFont =
    viewSettings.defaultFont.toLowerCase() === 'serif' ? 'serif' : 'sans-serif';

  const currentFontFamily =
    currentDefaultFont === 'serif' ? viewSettings.serifFont : viewSettings.sansSerifFont;

  const saveLinks = useSaveFontLinks();

  const linkFonts = async () => {
    const { files } = await selectFiles({ type: 'fonts', multiple: true });
    if (!files.length || !appService) return;
    const normalize = (path: string) => normalizeFilePathForIndex(path, appService.osPlatform);
    const managed = normalize(await appService.resolveFilePath('', 'Data')) + '/';
    const paths = new Map(
      useSettingsStore.getState().settings.linkedFontPaths?.map((path) => [normalize(path), path]),
    );
    for (const { path } of files) {
      if (!path || normalize(path).startsWith(managed)) {
        eventDispatcher.dispatch('toast', { type: 'error', message: _('Failed to load files') });
        continue;
      }
      paths.set(normalize(path), path);
    }
    if (paths.size) saveLinks([...paths.values()]);
  };

  const handleImportFont = () => {
    selectFiles({ type: 'fonts', multiple: true }).then(async (result) => {
      if (result.error || result.files.length === 0) return;
      setImportingFont(true);
      try {
        for (const selectedFile of result.files) {
          const fontInfo = await appService?.importFont(selectedFile.path || selectedFile.file);
          if (!fontInfo) continue;

          // Replace the spinner with the resolved font family name in-place,
          // so the card stays at the same grid position without layout jump.
          setImportingFont({ family: fontInfo.family });

          const customFont = addFont(fontInfo.path, {
            name: fontInfo.name,
            family: fontInfo.family,
            style: fontInfo.style,
            weight: fontInfo.weight,
            variable: fontInfo.variable,
            contentId: fontInfo.contentId,
            bundleDir: fontInfo.bundleDir,
            byteSize: fontInfo.byteSize,
          });
          // Save before the next await: a sync pull reloads the store from
          // settings, and one can land mid-import (closing the picker
          // focuses the window), dropping fonts not saved yet (#7671).
          saveCustomFonts(envConfig);
          console.log('Added custom font:', customFont);
          if (customFont && !customFont.error) {
            const loadedFont = await loadFont(envConfig, customFont.id);
            mountCustomFont(document, loadedFont);
            if (appService) void queueReplicaBinaryUpload('font', customFont, appService);
          }
        }
      } finally {
        // Keep the card visible — it now shows the font family name.
        // availableFamilies will pick it up on next render and the
        // importingFont card naturally becomes a regular font card.
        // We clear importingFont after a tick so availableFamilies
        // has a chance to include the new font first.
        setTimeout(() => setImportingFont(null), 0);
      }
    });
  };

  const handleDeleteFamily = (family: FontFamily) => {
    for (const font of family.fonts) {
      if (font) {
        if (removeFont(font.id)) {
          appService?.deleteFont(font);
          saveCustomFonts(envConfig);
          if (getAvailableFonts().length === 0) {
            setIsDeleteMode(false);
          }
        }
      }
    }
  };

  const isOnDevice = (font: CustomFont) => !font.unavailable && !font.error;

  // The faces this device lacks. A listed face can also be here as the user's
  // own import of another file, which leaves nothing to download (#9441).
  // The name alone can't tell: some fonts name every weight alike.
  const getCloudFonts = (family: FontFamily) =>
    family.fonts.filter(
      (font) =>
        font.unavailable &&
        !family.fonts.some(
          (f) =>
            isOnDevice(f) &&
            f.name === font.name &&
            f.weight === font.weight &&
            f.style === font.style &&
            !!f.variable === !!font.variable,
        ),
    );

  const isFamilyDownloading = (family: FontFamily) =>
    fileDownload?.family === family.name ||
    family.fonts.some((f) => f.contentId && getReplicaTransfer('font', f.contentId, 'download'));

  const handleSelectFamily = async (family: FontFamily) => {
    // Synced fonts download on demand: fetch every missing weight of the
    // family, then select it — the download handler mounts the faces. A file
    // sync backend goes first (#7793): a font that came through one may not be
    // in Readest Cloud, while queuing a Readest Cloud download can't tell.
    const cloudFonts = getCloudFonts(family);
    const selection = ++latestSelection.current;
    if (cloudFonts.length > 0) {
      setFileDownload({ family: family.name, selection });
      const queued = await Promise.all(
        cloudFonts.map(
          async (font) =>
            (await runFileFontDownload(envConfig, font)) ||
            (await queueReplicaBinaryDownload('font', font)) ||
            // Listed before its backend's Sync Custom Fonts was turned off (#7965).
            (await runFileFontDownload(envConfig, font, true)),
        ),
      ).finally(() => setFileDownload((shown) => (shown?.selection === selection ? null : shown)));
      if (!queued.some(Boolean)) {
        eventDispatcher.dispatch('toast', { type: 'error', message: _('Download failed') });
        if (!family.fonts.some(isOnDevice)) return;
      }
      // A family picked while this one downloaded keeps the selection.
      if (selection !== latestSelection.current) return;
    }
    if (currentDefaultFont === 'serif') {
      saveViewSettings(envConfig, bookKey, 'serifFont', family.name);
    } else {
      saveViewSettings(envConfig, bookKey, 'sansSerifFont', family.name);
    }
  };

  const toggleDeleteMode = () => {
    setIsDeleteMode(!isDeleteMode);
  };

  const getAvailableFamilies = (fonts: CustomFont[]): FontFamily[] => {
    const familyMap = new Map<string, string[]>();

    for (const font of fonts) {
      const family = font.family || font.name;
      if (!familyMap.has(family)) {
        familyMap.set(family, []);
      }
      familyMap.get(family)!.push(font.id);
    }

    return Array.from(familyMap.entries()).map(([family, ids]) => ({
      name: family,
      fonts: ids.map((id) => fonts.find((f) => f.id === id)!).filter((f): f is CustomFont => !!f),
    }));
  };

  const availableFonts = customFonts
    .filter((font) => !font.deletedAt)
    .sort((a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0));

  // Exclude the font that's currently shown by the importingFont card so
  // we don't render two cards for the same font family.
  const importingFamily =
    importingFont && typeof importingFont === 'object' ? importingFont.family : null;
  const visibleFonts = importingFamily
    ? availableFonts.filter((f) => (f.family || f.name) !== importingFamily)
    : availableFonts;

  const availableFamilies = getAvailableFamilies(visibleFonts);

  return (
    <div className='w-full'>
      <div className='mb-6 flex h-8 items-center justify-between'>
        <div className='breadcrumbs py-1'>
          <ul>
            <li>
              <button className='font-semibold' onClick={onBack}>
                {_('Font')}
              </button>
            </li>
            <li className='font-medium'>{_('Custom Fonts')}</li>
          </ul>
        </div>
        {availableFonts.length > 0 && (
          <button
            onClick={toggleDeleteMode}
            className={`btn btn-ghost btn-sm text-base-content gap-2`}
            title={isDeleteMode ? _('Cancel Delete') : _('Delete Font')}
          >
            {isDeleteMode ? (
              <>{_('Cancel')}</>
            ) : (
              <>
                <MdDelete className='h-4 w-4' />
                {_('Delete')}
              </>
            )}
          </button>
        )}
      </div>

      <div className='grid grid-cols-2 gap-4'>
        <FontAction icon={MdAdd} onClick={handleImportFont}>
          {_('Import Font')}
        </FontAction>
        {appService?.isDesktopApp && (
          <FontAction icon={MdLink} onClick={linkFonts} disabled={savingLinks}>
            {_('Use Fonts in Place')}
          </FontAction>
        )}
        {linkedFonts.map((font) => (
          <div
            key={font.id}
            className='border-base-200 eink-bordered col-span-2 flex items-center rounded-2xl border'
          >
            <button
              type='button'
              className='h-12 min-w-0 flex-1 truncate px-3 text-start'
              disabled={!font.loaded}
              title={font.path}
              style={{ fontFamily: font.family }}
              onClick={() => handleSelectFamily({ name: font.family || font.name, fonts: [font] })}
            >
              {font.name}
              {font.unavailable && ' (' + _('Unavailable') + ')'}
            </button>
            <button
              type='button'
              className='btn btn-ghost h-12 w-12'
              aria-label={_('Unlink') + ' ' + font.name}
              disabled={savingLinks}
              title={_('Unlink')}
              onClick={() =>
                saveLinks((settings.linkedFontPaths ?? []).filter((p) => p !== font.path))
              }
            >
              <MdLinkOff className='h-5 w-5' />
            </button>
          </div>
        ))}

        {importingFont && (
          <div className='card border-base-200 bg-base-100 h-12 border shadow-xs'>
            <div className='card-body flex items-center justify-center p-2'>
              {typeof importingFont === 'object' ? (
                <div
                  style={{ fontFamily: `"${importingFont.family}", sans-serif`, fontWeight: 400 }}
                  className='text-base-content line-clamp-1 break-all'
                >
                  {importingFont.family}
                </div>
              ) : (
                <div className='flex items-center gap-2 text-sm text-base-content/60'>
                  <svg className='h-4 w-4 animate-spin' viewBox='0 0 24 24' fill='none'>
                    <circle
                      className='opacity-25'
                      cx='12'
                      cy='12'
                      r='10'
                      stroke='currentColor'
                      strokeWidth='4'
                    />
                    <path
                      className='opacity-75'
                      fill='currentColor'
                      d='M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z'
                    />
                  </svg>
                  <span>{_('Importing...')}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {availableFamilies.map((family) => {
          const isCloudOnly = getCloudFonts(family).length > 0;
          const isDownloading = isCloudOnly && isFamilyDownloading(family);
          return (
            <div
              role='none'
              key={family.name}
              className={clsx(
                'card h-12 border shadow-xs',
                currentFontFamily === family.name
                  ? // eink-bordered: bg-primary/50 dodges the eink normalizer, so
                    // without it the selected card is black-on-black (#4454).
                    'border-primary/50 bg-primary/50 eink-bordered'
                  : `border-base-200 bg-base-100 ${isDeleteMode ? '' : 'cursor-pointer'}`,
              )}
              onClick={!isDeleteMode ? () => handleSelectFamily(family) : undefined}
              title={family.fonts.map((f) => f.name).join('\n')}
            >
              <div className='card-body flex flex-row items-center justify-center gap-2 p-2'>
                {isDownloading ? (
                  <span
                    role='status'
                    aria-label={_('Downloading…')}
                    className='loading loading-spinner loading-xs text-base-content/60 shrink-0'
                  />
                ) : (
                  isCloudOnly && (
                    <MdOutlineCloudDownload
                      role='img'
                      aria-label={_('Download from Cloud')}
                      className='text-base-content/60 h-4 w-4 shrink-0'
                    />
                  )
                )}
                <div
                  style={{
                    fontFamily: `"${family.name}", sans-serif`,
                    fontWeight: 400,
                  }}
                  className='text-base-content line-clamp-1 break-all'
                >
                  {family.name}
                </div>
                {isDeleteMode && (
                  <button
                    onClick={() => handleDeleteFamily(family)}
                    className='btn btn-ghost btn-xs absolute end-[-10px] top-[-10px] h-6 min-h-0 w-6 p-0 hover:bg-transparent'
                    title={_('Delete Font')}
                  >
                    <IoMdCloseCircleOutline className='text-base-content/75 h-6 w-6' />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <Tips className='mt-6'>
        <li>{_('Supported font formats: .ttf, .otf, .woff, .woff2')}</li>
        <li>{_('Custom fonts can be selected from the font lists in the Font panel')}</li>
      </Tips>
    </div>
  );
};

export default CustomFonts;
