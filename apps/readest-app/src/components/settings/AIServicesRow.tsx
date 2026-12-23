import React, { useEffect } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { getAIServices, READEST_CLOUD_AI } from '@/services/dictionaries/providers/contextProvider';
import {
  ensureCustomTranslatorsLoaded,
  useCustomTranslatorStore,
} from '@/store/customTranslatorStore';
import { NavigationRow } from './primitives';

interface AIServicesRowProps {
  icon?: React.ElementType;
  /** Name only the services that translate, which Readest Cloud's AI doesn't. */
  translating?: boolean;
  onOpen: () => void;
}

/** Opens AI Services, from Integrations and from each page whose features use one. */
const AIServicesRow: React.FC<AIServicesRowProps> = ({ icon, translating, onOpen }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { token } = useAuth();
  // Renders again when a service is added, renamed or removed.
  useCustomTranslatorStore((s) => s.translators);
  const names = getAIServices(token)
    .filter((s) => !translating || s.id !== READEST_CLOUD_AI)
    .map((s) => s.name);

  useEffect(() => {
    ensureCustomTranslatorsLoaded(envConfig);
  }, [envConfig]);

  return (
    <NavigationRow
      icon={icon}
      title={_('AI Services')}
      status={names.join(', ') || _('Use AI models with your own API key')}
      onClick={onOpen}
    />
  );
};

export default AIServicesRow;
