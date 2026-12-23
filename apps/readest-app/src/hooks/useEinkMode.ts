import { useCallback } from 'react';
import { setSwipePaging } from '@/utils/swipePaging';

export const useEinkMode = () => {
  const applyEinkMode = useCallback((isEink: boolean) => {
    if (isEink) {
      document.body.classList.add('no-transitions');
    } else {
      document.body.classList.remove('no-transitions');
    }
    document.documentElement.setAttribute('data-eink', isEink.toString());
    setSwipePaging(isEink);
  }, []);

  return { applyEinkMode };
};
