import React from 'react';

/**
 * What the mobile footer keeps clear at the bottom on Android. With navigation
 * buttons (#9231) that is what they cover of its book: not every WebView reports
 * them in env(), and env() is the screen's, whichever book the footer is in.
 */
export const ANDROID_BOTTOM_INSET =
  'var(--cell-navigation-bar-bottom, env(safe-area-inset-bottom))';

/** Up to the 44px toolbar: a taller panel scrolls in a short window. */
export const getPanelMaxHeight = (bottom: string) =>
  `calc(100dvh - ${bottom} - env(safe-area-inset-top) - 44px)`;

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
