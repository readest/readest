import React from 'react';

/**
 * What the mobile footer keeps clear at the bottom on Android: the navigation
 * buttons it shows with (#9231), which not every WebView reports in env().
 */
export const ANDROID_BOTTOM_INSET =
  'max(env(safe-area-inset-bottom), var(--navigation-bar-bottom, 0px))';

export const getNavigationIcon = (
  rtl: boolean | undefined,
  prevIcon: React.ReactNode,
  nextIcon: React.ReactNode,
) => (rtl ? nextIcon : prevIcon);

export const getNavigationLabel = (
  rtl: boolean | undefined,
  prevLabel: string,
  nextLabel: string,
) => (rtl ? nextLabel : prevLabel);

export const getNavigationHandler = (
  rtl: boolean | undefined,
  prevHandler: () => void,
  nextHandler: () => void,
) => (rtl ? nextHandler : prevHandler);
