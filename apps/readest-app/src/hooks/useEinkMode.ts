import { useCallback } from 'react';

export const useEinkMode = () => {
  const applyEinkMode = useCallback((isEink: boolean) => {
    document.body.classList.toggle('no-transitions', isEink);
    document.documentElement.dataset['eink'] = String(isEink);
    try {
      localStorage.setItem('isEink', String(isEink));
    } catch {
      // The setting still applies to this window.
    }
  }, []);

  return { applyEinkMode };
};
