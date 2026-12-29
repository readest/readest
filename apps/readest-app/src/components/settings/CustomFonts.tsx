import clsx from 'clsx';
import React, { useState } from 'react';
import { MdAdd, MdDelete, MdOutlineCloudDownload, MdOutlineFolder } from 'react-icons/md';
import { IoMdCloseCircleOutline } from 'react-icons/io';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useTransferStore } from '@/store/transferStore';
import { useFileSelector } from '@/hooks/useFileSelector';
import { getFontNameFamily } from '@/hooks/useFontPreviews';
import { isTauriAppPlatform } from '@/services/environment';
import { saveSysSettings, saveViewSettings } from '@/helpers/settings';
import { CustomFont, mountCustomFont } from '@/styles/fonts';
import {
  queueReplicaBinaryDownload,
  queueReplicaBinaryUpload,
} from '@/services/sync/replicaBinaryUpload';
import { runFileFontDownload } from '@/services/sync/file/runLibrarySync';
import { eventDispatcher } from '@/utils/event';
import { getFilename } from '@/utils/path';
import { requestStoragePermission } from '@/utils/permission';
import SegmentedControl from '@/components/SegmentedControl';
import { BoxedList, Tips } from './primitives';
import { useSettingsSubPageBack } from './settingsSubPageBack';

interface CustomFontsProps {
  bookKey: string;
  onBack: () => void;
  /** Whether the Font panel offers a CJK font, which can then be chosen here too. */
  hasCJKFont?: boolean;
}

type FontFamily = {
  name: string;
  fonts: CustomFont[];
};

// The last pick for each font setting. A download goes on while this page is closed.
const latestPicks: Record<string, { family: string; ownBook: string }> = {};

/**
 * Quiet outlined card matching the surrounding font family cards' visual weight
 * (border-base-200 bg, hover lifts to base-200). eink-bordered keeps the
 * boundary visible in eink.
 */
const AddCard: React.FC<{ icon: React.ElementType; label: string; onClick: () => void }> = ({
  icon: Icon,
  label,
  onClick,
}) => (
  <button
    type='button'
    onClick={onClick}
    className={clsx(
      'bg-base-100 eink-bordered group flex min-h-12 items-center justify-center gap-2 rounded-2xl px-2',
      'border-base-200 hover:border-base-300 hover:bg-base-300/40 border',
      'text-base-content text-sm font-medium',
      'transition-colors duration-150',
      'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
    )}
  >
    <span
      className={clsx(
        // eink-inverted keeps the icon legible on its dark badge (#4454).
        'eink-inverted',
        'flex h-5 w-5 shrink-0 items-center justify-center rounded-full',
        'bg-base-200 text-base-content/60',
        'transition-colors duration-150',
        'group-hover:bg-base-content group-hover:text-base-100',
      )}
    >
      <Icon className='h-3.5 w-3.5' />
    </span>
    <span className='line-clamp-2'>{label}</span>
  </button>
);

const CustomFonts: React.FC<CustomFontsProps> = ({ bookKey, onBack, hasCJKFont }) => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  // Escape and Android Back take the breadcrumb's way out, back to the Font
  // panel, instead of closing Settings (this page has no SubPageHeader).
  useSettingsSubPageBack(onBack);
  const { settings } = useSettingsStore();
  const {
    fonts: customFonts,
    folderFonts,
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
  const [fileDownloads, setFileDownloads] = useState<{ family: string }[]>([]);

  const { selectFiles } = useFileSelector(appService, _);

  const mainFont =
    viewSettings.defaultFont.toLowerCase() === 'serif' ? 'serifFont' : 'sansSerifFont';
  const [isCJKChosen, setIsCJKChosen] = useState(false);
  // The setting that a tapped family goes to.
  const targetFont = isCJKChosen ? 'defaultCJKFont' : mainFont;
  const currentFontFamily = viewSettings[targetFont];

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
            // The app shows a preview here, and loads the font once a book uses it.
            if (!isTauriAppPlatform()) {
              mountCustomFont(document, await loadFont(envConfig, customFont.id));
            }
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

  const fontFolders = settings.fontFolders ?? [];

  const handleAddFolder = async () => {
    if (!appService) return;
    if (appService.isAndroidApp && !(await requestStoragePermission())) return;
    const folder = await appService.selectDirectory('read');
    const folders = useSettingsStore.getState().settings.fontFolders ?? [];
    if (!folder || folders.includes(folder)) return;
    await saveSysSettings(envConfig, 'fontFolders', [...folders, folder]);
  };

  const handleRemoveFolder = (folder: string) =>
    saveSysSettings(
      envConfig,
      'fontFolders',
      fontFolders.filter((f) => f !== folder),
    );

  const getFolderStatus = (folder: string) => {
    const fonts = folderFonts[folder];
    if (fonts === undefined) return _('Loading…');
    return fonts ? _('{{count}} files', { count: fonts.length }) : _('Unavailable');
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
    fileDownloads.some((download) => download.family === family.name) ||
    family.fonts.some((f) => f.contentId && getReplicaTransfer('font', f.contentId, 'download'));

  const handleSelectFamily = async (family: FontFamily) => {
    // Synced fonts download on demand: fetch every missing weight of the
    // family, then select it — the download handler mounts the faces. A file
    // sync backend goes first (#7793): a font that came through one may not be
    // in Readest Cloud, while queuing a Readest Cloud download can't tell.
    const cloudFonts = getCloudFonts(family);
    const ownBook = viewSettings.isGlobal === false ? bookKey : '';
    const pick = { family: family.name, ownBook };
    latestPicks[targetFont] = pick;
    if (cloudFonts.length > 0) {
      setFileDownloads((downloads) => [...downloads, pick]);
      const queued = await Promise.all(
        cloudFonts.map(
          async (font) =>
            (await runFileFontDownload(envConfig, font)) ||
            (await queueReplicaBinaryDownload('font', font)) ||
            // Listed before its backend's Sync Custom Fonts was turned off (#7965).
            (await runFileFontDownload(envConfig, font, true)),
        ),
      ).finally(() => setFileDownloads((downloads) => downloads.filter((d) => d !== pick)));
      if (!queued.some(Boolean)) {
        eventDispatcher.dispatch('toast', { type: 'error', message: _('Download failed') });
        if (!family.fonts.some(isOnDevice)) return;
      }
      // A font chosen while this one downloaded stays, here or anywhere else (#9944).
      const { globalViewSettings } = useSettingsStore.getState().settings;
      const current = (getViewSettings(bookKey) || globalViewSettings)[targetFont];
      if (current !== currentFontFamily) return;
      const latest = latestPicks[targetFont]!;
      // Two books with settings of their own have a pick each.
      const forOtherBook = ownBook && latest.ownBook && ownBook !== latest.ownBook;
      if (latest.family !== family.name && !forOtherBook) return;
    }
    saveViewSettings(envConfig, bookKey, targetFont, family.name);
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

      {hasCJKFont && availableFonts.length > 0 && (
        <SegmentedControl
          fullWidth
          // Its track has the panel's own color.
          className='border-base-300 mb-4 border'
          ariaLabel={_('Preferred Font')}
          options={[
            {
              value: mainFont,
              label: mainFont === 'serifFont' ? _('Serif Font') : _('Sans-Serif Font'),
            },
            { value: 'defaultCJKFont', label: _('CJK Font') },
          ]}
          value={targetFont}
          onChange={(font) => setIsCJKChosen(font === 'defaultCJKFont')}
        />
      )}

      <div className='grid grid-cols-2 gap-4'>
        <AddCard icon={MdAdd} label={_('Import Font')} onClick={handleImportFont} />
        {isTauriAppPlatform() && (
          <AddCard icon={MdOutlineFolder} label={_('Add Font Folder')} onClick={handleAddFolder} />
        )}

        {importingFont && (
          <div className='card border-base-200 bg-base-100 h-12 border shadow-xs'>
            <div className='card-body flex items-center justify-center p-2'>
              {typeof importingFont === 'object' ? (
                <div
                  style={{
                    fontFamily: getFontNameFamily(importingFont.family, 'sans-serif'),
                    fontWeight: 400,
                  }}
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
                    fontFamily: getFontNameFamily(family.name, 'sans-serif'),
                    fontWeight: 400,
                    // Asks for the previews of the cards in view only.
                    contentVisibility: 'auto',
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

      {fontFolders.length > 0 && (
        <BoxedList
          className='mt-6'
          title={_('Font Folders')}
          description={_('Readest uses the fonts in these folders without copying or syncing them')}
        >
          {fontFolders.map((folder) => (
            <div key={folder} className='flex min-h-14 items-center gap-2 py-2 pe-2'>
              <div className='min-w-0 flex-1'>
                <div
                  dir='auto'
                  className='truncate font-medium [text-align:-webkit-match-parent] [text-align:match-parent]'
                  title={folder}
                >
                  {getFilename(folder) || folder}
                </div>
                {/* A path reads left to right in an RTL UI too. */}
                <div
                  className='text-base-content/65 truncate text-[0.85em] rtl:text-right'
                  dir='ltr'
                >
                  {folder}
                </div>
              </div>
              <span className='text-base-content/65 shrink-0 text-[0.85em]'>
                {getFolderStatus(folder)}
              </span>
              <button
                type='button'
                onClick={() => handleRemoveFolder(folder)}
                className='btn btn-ghost btn-sm shrink-0 px-1'
                aria-label={_('Remove')}
                title={_('Remove')}
              >
                <IoMdCloseCircleOutline className='text-base-content/75 h-5 w-5' />
              </button>
            </div>
          ))}
        </BoxedList>
      )}

      <Tips className='mt-6'>
        <li>{_('Supported font formats: .ttf, .otf, .woff, .woff2')}</li>
        <li>{_('Custom fonts can be selected from the font lists in the Font panel')}</li>
      </Tips>
    </div>
  );
};

export default CustomFonts;
