import clsx from 'clsx';
import React from 'react';
import { IoIosList as TOCIcon } from 'react-icons/io';
import { RxSlider as SliderIcon } from 'react-icons/rx';
import { RiFontFamily as FontIcon } from 'react-icons/ri';
import { PiSun as ColorIcon } from 'react-icons/pi';
import {
  MdOutlineHeadphones as TTSIcon,
  MdOutlineSearch,
  MdOutlineBookmarkBorder,
  MdOutlineEditNote,
  MdOutlineSettings,
} from 'react-icons/md';
import { useSettingsStore } from '@/store/settingsStore';
import {
  MOBILE_FOOTER_LABELS,
  resolveMobileFooter,
  type MobileFooterAction,
} from '@/utils/mobileFooter';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useSidebarStore } from '@/store/sidebarStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import Button from '@/components/Button';
import { Insets } from '@/types/misc';

interface NavigationBarProps {
  bookKey: string;
  actionTab: string;
  gridInsets: Insets;
  forceMobileLayout: boolean;
  // Keeps the row clear of iPhone Duo's side status strip (#6307).
  insetStyle?: React.CSSProperties;
  onSetActionTab: (tab: string) => void;
}

export const NavigationBar: React.FC<NavigationBarProps> = ({
  bookKey,
  actionTab,
  gridInsets,
  forceMobileLayout,
  insetStyle,
  onSetActionTab,
}) => {
  const isMobile = forceMobileLayout || window.innerWidth < 640 || window.innerHeight < 640;
  const _ = useTranslation();
  const { appService } = useEnv();
  const { getViewState } = useReaderStore();
  const { isSideBarVisible, isSideBarPinned } = useSidebarStore();

  const viewState = getViewState(bookKey);
  const saved = useSettingsStore((state) => state.settings.mobileFooterActions);
  const actions = resolveMobileFooter(saved).filter(
    (action) => action !== 'toc' || !isSideBarVisible || !isSideBarPinned,
  );
  const tocIconSize = useResponsiveSize(23);
  const fontIconSize = useResponsiveSize(18);
  const navPadding = isMobile ? `${gridInsets.bottom * 0.33 + 16}px` : '0px';

  if (!actions.length) return null;
  const icons: Record<MobileFooterAction, React.ReactNode> = {
    toc: <TOCIcon size={tocIconSize} />,
    color: <ColorIcon className={clsx(actionTab === 'color' && 'text-blue-500')} />,
    progress: <SliderIcon className={clsx(actionTab === 'progress' && 'text-blue-500')} />,
    font: (
      <FontIcon size={fontIconSize} className={clsx(actionTab === 'font' && 'text-blue-500')} />
    ),
    tts: <TTSIcon className={viewState?.ttsEnabled ? 'text-blue-500' : ''} />,
    search: <MdOutlineSearch />,
    bookmark: <MdOutlineBookmarkBorder />,
    note: <MdOutlineEditNote />,
    settings: <MdOutlineSettings />,
  };

  return (
    <div
      className={clsx(
        'mobile-footer-actions not-eink:bg-base-200 eink:bg-base-100 z-30 mt-auto flex w-full justify-between py-4',
        actions.length > 5 ? 'gap-2 overflow-x-auto px-3 [&>button]:shrink-0' : 'px-8',
        'eink:border-base-content eink:border-t',
        !forceMobileLayout && 'sm:hidden',
      )}
      style={{
        paddingBottom: appService?.isAndroidApp
          ? `calc(env(safe-area-inset-bottom) + 16px)`
          : navPadding,
        ...insetStyle,
      }}
    >
      {actions.map((action) => (
        <Button
          key={action}
          label={_(MOBILE_FOOTER_LABELS[action])}
          icon={icons[action]}
          onClick={() => onSetActionTab(action)}
        />
      ))}
    </div>
  );
};
