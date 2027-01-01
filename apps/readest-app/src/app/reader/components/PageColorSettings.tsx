import clsx from 'clsx';
import React from 'react';
import { MdCompare, MdContrast } from 'react-icons/md';

import { CONTRAST_STEP, MAX_CONTRAST, MIN_CONTRAST } from '@/services/constants';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookData } from '@/store/bookDataStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useTranslation } from '@/hooks/useTranslation';
import { saveViewSettings } from '@/helpers/settings';
import { SettingLabel } from '@/components/settings/primitives';
import { Toggle } from '@/components/primitives/toggle';
import Slider from '@/components/Slider';

/**
 * What changes the colors of a PDF's or a comic's pages, for this book alone. Shared by
 * the toolbar's Appearance menu and the phone footer's Color panel (#10217).
 */
const PageColorSettings: React.FC<{ bookKey: string; className?: string }> = ({
  bookKey,
  className,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const bookData = useBookData(bookKey);
  useBookViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);
  if (!viewSettings || !bookData?.isFixedLayout) return null;

  const { contrast = 100, lastContrast, applyThemeToPDF } = viewSettings;
  const contrastLabel = _('Contrast', { context: 'control' });

  const saveContrast = (value: number) =>
    saveViewSettings(envConfig, bookKey, 'contrast', value, true, true);

  // Compares the page with its original: 100% and back (#9248).
  const toggleContrast = () => {
    if (contrast !== 100) viewSettings.lastContrast = contrast;
    saveContrast(contrast === 100 ? lastContrast! : 100);
  };

  return (
    <div className={clsx('flex flex-col gap-3', className)}>
      {bookData.book?.format === 'PDF' && appService?.supportsCanvasContext2DFilter && (
        <label className='flex min-h-11 cursor-pointer items-center justify-between gap-3'>
          <SettingLabel>{_('Apply Theme Colors')}</SettingLabel>
          <Toggle
            checked={applyThemeToPDF}
            onChange={() =>
              saveViewSettings(envConfig, bookKey, 'applyThemeToPDF', !applyThemeToPDF, true, true)
            }
          />
        </label>
      )}
      <div className='flex items-center gap-2'>
        <Slider
          stepEnds
          label={contrastLabel}
          initialValue={contrast}
          bubbleLabel={`${contrast}%`}
          minIcon={<MdContrast size={16} />}
          maxIcon={<MdContrast size={24} />}
          min={MIN_CONTRAST}
          max={MAX_CONTRAST}
          step={CONTRAST_STEP}
          onChange={saveContrast}
        />
        <button
          type='button'
          className='btn btn-ghost eink:disabled:opacity-40 h-11 min-h-11 w-11 shrink-0 p-0'
          title={
            contrast === 100 && lastContrast
              ? `${contrastLabel} ${lastContrast}%`
              : _('Reset Contrast')
          }
          disabled={contrast === 100 && !lastContrast}
          onClick={toggleContrast}
        >
          <MdCompare size={20} />
        </button>
      </div>
    </div>
  );
};

export default PageColorSettings;
