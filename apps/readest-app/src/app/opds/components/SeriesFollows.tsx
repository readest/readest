import { useEffect, useRef, useState } from 'react';
import { md5 } from 'js-md5';
import { MdExpandMore } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import type { OPDSCatalog } from '@/types/opds';
import { getOPDSLocalizedText } from '@/services/opds/metadata';
import { MAX_KNOWN_ENTRIES, MAX_FEEDS_PER_CRAWL } from '@/services/opds/types';
import { resolveURL } from '../utils/opdsUtils';

type Follow = { paused: boolean; checked?: number; known: string[]; updates: string[] };
const keyFor = (catalog: OPDSCatalog) => 'opds-follow:' + catalog.id + ':' + md5(catalog.url);
function read(key: string): Follow | undefined {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? undefined;
  } catch {
    return undefined;
  }
}

function Series({ catalog, onOpen }: { catalog: OPDSCatalog; onOpen: () => void }) {
  const _ = useTranslation();
  const key = keyFor(catalog);
  const [follow, setFollow] = useState(() => read(key));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef<AbortController>(null);
  const save = (next?: Follow) => {
    if (next) localStorage.setItem(key, JSON.stringify(next));
    else localStorage.removeItem(key);
    setFollow(next);
  };
  const refresh = async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      const { fetchFeed, findNewestFeedURL, getEntryId, getNextPageUrl, getSubsectionURLs } =
        await import('@/services/opds/feedChecker');
      const pending = new Set([catalog.url]);
      const entries = new Map<string, string>();
      let checked = 0;
      for (const url of pending) {
        if (controller.signal.aborted) return;
        // Never replace a complete baseline with only the first pages of a catalog.
        if (++checked > MAX_FEEDS_PER_CRAWL) throw new Error('Incomplete chapter list');
        const result = await fetchFeed(url, catalog, controller.signal);
        if (!result) throw new Error('Feed unavailable');
        const { feed, baseURL } = result;
        const groups = [feed, ...(feed.groups ?? [])];
        if (!groups.some((group) => group.publications?.length)) {
          const newest = findNewestFeedURL(feed, baseURL);
          if (newest && newest !== url) pending.add(newest);
          else for (const child of getSubsectionURLs(feed, baseURL)) pending.add(child);
        }
        for (const group of groups) {
          for (const pub of group.publications ?? []) {
            const id = pub.metadata.id || pub.metadata.identifier || getEntryId(pub, baseURL);
            if (id) entries.set(md5(id), getOPDSLocalizedText(pub.metadata.title) || _('Untitled'));
          }
        }
        const next = getNextPageUrl(feed);
        if (next) pending.add(resolveURL(next, baseURL));
      }
      if (controller.signal.aborted) return;
      const before = read(key);
      if (!before || before.paused) {
        setFollow(before);
        return;
      }
      const known = new Set(before.known);
      const updates = before.checked
        ? [...entries].filter(([id]) => !known.has(id)).map(([, title]) => title)
        : [];
      save({
        paused: false,
        checked: Date.now(),
        known: [...new Set([...entries.keys(), ...known])].slice(
          0,
          Math.max(entries.size, MAX_KNOWN_ENTRIES),
        ),
        updates: [...updates, ...before.updates].slice(0, 50),
      });
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  useEffect(() => {
    if (follow && !follow.paused) void refresh();
    return () => active.current?.abort();
    // A check belongs to the visible list and its original feed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const stop = (next?: Follow) => {
    active.current?.abort();
    setBusy(false);
    setFailed(false);
    save(next);
  };
  return (
    <div className='border-base-300 border-t py-2'>
      <div className='flex items-center justify-between gap-2'>
        <button onClick={onOpen} className='min-h-11 text-start font-medium'>
          {catalog.name}
        </button>
        {!follow && (
          <button
            className='btn btn-ghost btn-sm min-h-11'
            onClick={() => {
              save({ known: [], updates: [], paused: false });
              void refresh();
            }}
          >
            {_('Follow')}
          </button>
        )}
      </div>
      {follow && (
        <>
          <div role='status' className='text-sm'>
            {busy
              ? _('Checking...')
              : failed
                ? _('Check failed')
                : follow.paused
                  ? _('Paused')
                  : null}
            {follow.checked && (
              <p>
                {_('Last checked')} · {new Date(follow.checked).toLocaleString()}
              </p>
            )}
          </div>
          <ul>
            {follow.updates.map((title, i) => (
              <li key={i} className='py-1 text-sm'>
                {title}
              </li>
            ))}
          </ul>
          <div className='flex flex-wrap gap-1'>
            {follow.updates.length > 0 && (
              <button
                className='btn btn-ghost btn-sm min-h-11'
                onClick={() => save({ ...follow, updates: [] })}
              >
                {_('Dismiss')}
              </button>
            )}
            {!follow.paused && (
              <button className='btn btn-ghost btn-sm min-h-11' disabled={busy} onClick={refresh}>
                {_('Refresh')}
              </button>
            )}
            <button
              className='btn btn-ghost btn-sm min-h-11'
              onClick={() => {
                stop({ ...follow, paused: !follow.paused });
                if (follow.paused) void refresh();
              }}
            >
              {follow.paused ? _('Resume') : _('Pause')}
            </button>
            <button className='btn btn-ghost btn-sm min-h-11' onClick={() => stop()}>
              {_('Unfollow')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function SeriesFollows({
  catalogs,
  onOpen,
}: {
  catalogs: OPDSCatalog[];
  onOpen: (catalog: OPDSCatalog) => void;
}) {
  const _ = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <details
      className='group eink-bordered border-base-300 mb-4 rounded-lg border px-3'
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className='flex cursor-pointer list-none items-center justify-between gap-2 py-3 font-medium [&::-webkit-details-marker]:hidden'>
        {_('Chapter Updates')}
        <MdExpandMore
          aria-hidden='true'
          className='h-5 w-5 shrink-0 group-open:rotate-180 motion-safe:transition-transform'
        />
      </summary>
      {open &&
        catalogs
          .filter((c) => !c.disabled)
          .map((c) => <Series key={keyFor(c)} catalog={c} onOpen={() => onOpen(c)} />)}
    </details>
  );
}
