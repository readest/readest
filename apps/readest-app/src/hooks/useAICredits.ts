import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { getAPIBaseUrl } from '@/services/environment';
import { QuotaType } from '@/types/quota';
import { isSelfHosted } from '@/utils/access';
import { useTranslation } from './useTranslation';

type AICredits = { used: number; total: number; resetIn: number | null };

/**
 * This week's Readest Cloud AI credits as a quota row. They change with every
 * request, so they come from the server rather than the session's claims.
 * Null while loading, when signed out, and on a self-hosted server, which has
 * no Readest Cloud AI.
 */
export const useAICredits = (): QuotaType | null => {
  const _ = useTranslation();
  const { token, user } = useAuth();
  const [loaded, setLoaded] = useState<{
    userId: string;
    credits: AICredits;
    resetAt: number | null;
  } | null>(null);
  const userId = user?.id;

  useEffect(() => {
    if (!token || !userId || isSelfHosted()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // `ended` is what to show if asking fails when a week has ended: nothing
    // used, until the next request starts a new week.
    const load = (ended?: AICredits) =>
      fetch(`${getAPIBaseUrl()}/ai/credits`, { headers: { Authorization: `Bearer ${token}` } })
        .then((res) => (res.ok ? (res.json() as Promise<AICredits>) : null))
        .catch(() => null)
        .then((answer) => {
          const credits = answer ?? ended;
          if (cancelled || !credits) return;
          // The server says how long the week has left, so the device's clock
          // can't make the page ask, or give up, while the week still runs.
          const { resetIn } = credits;
          setLoaded({ userId, credits, resetAt: resetIn === null ? null : Date.now() + resetIn });
          // A page left open when the week ends asks again then, for the new week.
          if (resetIn !== null) {
            const next = { used: 0, total: credits.total, resetIn: null };
            timer = setTimeout(() => load(next), resetIn);
          }
        });
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [token, userId]);

  // Only the signed-in account's credits, never a previous account's.
  const current = loaded && loaded.userId === userId ? loaded : null;
  if (!current) return null;
  const { credits } = current;
  return {
    name: _('AI Credits'),
    tooltip: _('{{percentage}}% of Weekly AI Credits Used.', {
      percentage: Math.round((credits.used / credits.total) * 100),
    }),
    used: Math.round(credits.used * 10) / 10,
    total: credits.total,
    unit: '',
    resetAt: current.resetAt ?? undefined,
  };
};
