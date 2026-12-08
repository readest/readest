import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { getAPIBaseUrl } from '@/services/environment';
import { QuotaType } from '@/types/quota';
import { isSelfHosted } from '@/utils/access';
import { useTranslation } from './useTranslation';

type AICredits = { used: number; total: number; resetAt: number | null };

/**
 * This week's Readest Cloud AI credits as a quota row. They change with every
 * request, so they come from the server rather than the session's claims.
 * Null while loading, when signed out, and on a self-hosted server, which has
 * no Readest Cloud AI.
 */
export const useAICredits = (): QuotaType | null => {
  const _ = useTranslation();
  const { token, user } = useAuth();
  const [loaded, setLoaded] = useState<{ userId: string; credits: AICredits } | null>(null);
  const userId = user?.id;

  useEffect(() => {
    if (!token || !userId || isSelfHosted()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      fetch(`${getAPIBaseUrl()}/ai/credits`, { headers: { Authorization: `Bearer ${token}` } })
        .then((res) => (res.ok ? (res.json() as Promise<AICredits>) : null))
        .then((credits) => {
          if (cancelled || !credits) return;
          setLoaded({ userId, credits });
          // A page left open when the week ends asks again then, for the new
          // week. At least a minute later: with the device clock ahead of the
          // server, the answer still names the same end.
          if (credits.resetAt) {
            timer = setTimeout(load, Math.max(credits.resetAt - Date.now(), 60_000));
          }
        })
        .catch(() => {});
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [token, userId]);

  // Only the signed-in account's credits, never a previous account's.
  const credits = loaded && loaded.userId === userId ? loaded.credits : null;
  if (!credits) return null;
  return {
    name: _('AI Credits'),
    tooltip: _('{{percentage}}% of Weekly AI Credits Used.', {
      percentage: Math.round((credits.used / credits.total) * 100),
    }),
    used: Math.round(credits.used * 10) / 10,
    total: credits.total,
    unit: '',
    resetAt: credits.resetAt ?? undefined,
  };
};
