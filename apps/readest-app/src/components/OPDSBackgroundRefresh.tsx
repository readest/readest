'use client';

import { useOPDSBackgroundRefresh } from '@/hooks/useOPDSSubscriptions';

const OPDSBackgroundRefresh = () => {
  useOPDSBackgroundRefresh();
  return null;
};

export default OPDSBackgroundRefresh;
