import { createContext, useContext } from 'react';

/** Whether the app shell (the page area inside the app-lock gate) is visible. */
export const AppShellVisibleContext = createContext(true);

export const useAppShellVisible = () => useContext(AppShellVisibleContext);
