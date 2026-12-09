import clsx from 'clsx';
import React from 'react';

import { MdArrowBackIosNew, MdOutlinePushPin, MdPushPin, MdSettings } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useSettingsStore } from '@/store/settingsStore';
import { useTrafficLightStore } from '@/store/trafficLightStore';
import { NotebookTab } from '@/store/notebookStore';
import { getDirFromUILanguage } from '@/utils/rtl';
import { getNotebookTabs } from './notebookTabs';
import XRayMenu from './XRayMenu';

const NotebookHeader: React.FC<{
  bookKey: string;
  activeTab: NotebookTab;
  isPinned: boolean;
  isFullScreenMobile?: boolean;
  handleClose: () => void;
  handleTogglePin: () => void;
}> = ({
  bookKey,
  activeTab,
  isPinned,
  isFullScreenMobile = false,
  handleClose,
  handleTogglePin,
}) => {
  const _ = useTranslation();
  const iconSize15 = useResponsiveSize(15);
  const iconSize18 = useResponsiveSize(18);
  const { setSettingsDialogBookKey, setActiveSettingsItemId, setSettingsDialogOpen } =
    useSettingsStore();
  const { title, titleIcon: TitleIcon, settings } = getNotebookTabs(_)[activeTab];
  // An RTL UI puts the notebook at the window's top left, under the macOS
  // traffic lights.
  const { isTrafficLightVisible } = useTrafficLightStore();
  const uiRtl = getDirFromUILanguage() === 'rtl';
  const trafficLightRoom = isTrafficLightVisible && uiRtl;

  const openSettings = (id: string) => {
    setSettingsDialogBookKey(bookKey);
    setActiveSettingsItemId(id);
    setSettingsDialogOpen(true);
  };

  return (
    <div
      className={clsx(
        'notebook-header relative flex h-11 items-center px-3',
        trafficLightRoom && 'sm:pl-20',
      )}
      dir={uiRtl ? 'rtl' : 'ltr'}
    >
      <div className='absolute inset-0 z-[-1] flex items-center justify-center gap-2'>
        <TitleIcon size={iconSize18} />
        <div className='notebook-title text-sm font-medium'>{title}</div>
      </div>
      <div className='flex w-full items-center gap-x-4'>
        {/* Back at the start, full screen too: the end is the tab's, for its actions. */}
        <button
          title={_('Close')}
          aria-label={_('Close')}
          onClick={handleClose}
          className={clsx(
            'btn btn-ghost btn-circle flex h-11 min-h-11 w-11 hover:bg-transparent',
            !isFullScreenMobile && 'sm:hidden',
          )}
        >
          <MdArrowBackIosNew className={uiRtl ? 'rotate-180' : undefined} />
        </button>
        <button
          title={isPinned ? _('Unpin Notebook') : _('Pin Notebook')}
          onClick={handleTogglePin}
          className={clsx(
            'btn btn-ghost btn-circle hidden h-6 min-h-6 w-6 sm:flex',
            isPinned ? 'bg-base-300' : 'bg-base-300/65',
            'eink:bg-transparent',
          )}
        >
          {isPinned ? <MdPushPin size={iconSize15} /> : <MdOutlinePushPin size={iconSize15} />}
        </button>
        <div className='ms-auto flex items-center'>
          {activeTab === 'xray' && <XRayMenu bookKey={bookKey} />}
          {settings && (
            <button
              title={settings.label}
              aria-label={settings.label}
              onClick={() => openSettings(settings.id)}
              className='btn btn-ghost btn-circle h-8 min-h-8 w-8'
            >
              <MdSettings size={iconSize18} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default NotebookHeader;
