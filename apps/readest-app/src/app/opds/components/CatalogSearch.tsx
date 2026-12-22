import { useEffect, useRef, useState } from 'react';
import type { OPDSCatalog, OPDSSearch } from '@/types/opds';
import { useTranslation } from '@/hooks/useTranslation';
import { getOPDSLocalizedText } from '@/services/opds/metadata';
import {
  expandOPDSSearchTemplate,
  isSearchLink,
  normalizeOpenSearchTemplates,
  parseOPDSXML,
  resolveURL,
  MIME,
} from '../utils/opdsUtils';

type Hit = { title: string; language?: string; url: string };

async function search(catalog: OPDSCatalog, query: string, signal: AbortSignal): Promise<Hit[]> {
  const { fetchFeed, requestCatalog } = await import('@/services/opds/feedChecker');
  const start = await fetchFeed(catalog.url, catalog, signal);
  const link = start?.feed.links?.find(isSearchLink);
  if (!start || !link?.href) throw new Error('No search link');
  let url: string;
  if (link.type === MIME.OPENSEARCH) {
    const { getOpenSearch } = await import('foliate-js/opds.js');
    const res = await requestCatalog(resolveURL(link.href, start.baseURL), catalog, signal);
    if (!res.ok) throw new Error('Search unavailable');
    const descriptor = getOpenSearch(
      normalizeOpenSearchTemplates(parseOPDSXML(await res.text())),
    ) as OPDSSearch;
    const params = new Map<string | undefined, Map<string, string>>();
    for (const p of descriptor.params) {
      const ns = p.ns ?? undefined;
      const values = params.get(ns) ?? new Map<string, string>();
      values.set(
        p.name,
        p.name === 'searchTerms'
          ? query
          : p.name === 'count'
            ? '20'
            : p.name === 'startPage'
              ? '1'
              : p.value || '',
      );
      params.set(ns, values);
    }
    url = resolveURL(descriptor.search(params), res.url);
  } else {
    url = resolveURL(expandOPDSSearchTemplate(link.href, query), start.baseURL);
  }
  const result = await fetchFeed(url, catalog, signal);
  if (!result) throw new Error('Search unavailable');
  const hits: Hit[] = [];
  for (const group of [result.feed, ...(result.feed.groups ?? [])]) {
    for (const entry of group.navigation ?? []) {
      if (entry.href && entry.title)
        hits.push({ title: entry.title, url: resolveURL(entry.href, result.baseURL) });
    }
    for (const item of group.publications ?? []) {
      const { title, language } = item.metadata;
      const detail = item.links?.find((l) => l.rel === 'alternate' || l.rel === 'subsection');
      hits.push({
        title: getOPDSLocalizedText(title) || catalog.name,
        language: Array.isArray(language) ? language.join(', ') : language,
        url: detail?.href ? resolveURL(detail.href, result.baseURL) : url,
      });
    }
  }
  return hits.filter((h) => {
    try {
      return new URL(h.url).origin === new URL(catalog.url).origin;
    } catch {
      return false;
    }
  });
}

export function CatalogSearch({
  catalogs,
  onOpen,
}: {
  catalogs: OPDSCatalog[];
  onOpen: (catalog: OPDSCatalog) => void;
}) {
  const _ = useTranslation();
  const [selected, setSelected] = useState<string[]>([]);
  const [results, setResults] = useState<Record<string, Hit[] | null | 'loading'>>({});
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const active = useRef<AbortController>(null);
  useEffect(() => () => active.current?.abort(), []);
  const reset = () => {
    active.current?.abort();
    setResults({});
  };
  const run = () => {
    reset();
    const controller = new AbortController();
    active.current = controller;
    for (const catalog of catalogs) {
      if (!selected.includes(catalog.id) || catalog.disabled) continue;
      const update = (value: Hit[] | null | 'loading') => {
        if (!controller.signal.aborted) setResults((prev) => ({ ...prev, [catalog.id]: value }));
      };
      update('loading');
      search(catalog, term.trim(), controller.signal).then(update, () => update(null));
    }
  };
  return (
    <details
      className='border-base-300 mb-4 rounded-lg border px-3'
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) reset();
      }}
    >
      <summary className='cursor-pointer py-3 font-medium'>{_('Search Catalogs')}</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
        className='mb-3'
      >
        {open &&
          catalogs
            .filter((c) => !c.disabled)
            .map((c) => (
              <label key={c.id} className='flex min-h-11 items-center gap-2'>
                <input
                  className='checkbox checkbox-sm'
                  type='checkbox'
                  checked={selected.includes(c.id)}
                  onChange={(e) => {
                    reset();
                    setSelected(
                      e.target.checked ? [...selected, c.id] : selected.filter((id) => id !== c.id),
                    );
                  }}
                />
                <span dir='auto' className='min-w-0 truncate'>
                  {c.name}
                </span>
              </label>
            ))}
        <div className='flex gap-2'>
          <input
            aria-label={_('Search')}
            placeholder={_('Title, Author, Tag, etc...')}
            type='search'
            className='input min-h-11 min-w-0 flex-1'
            value={term}
            onChange={(e) => {
              reset();
              setTerm(e.target.value);
            }}
          />
          <button className='btn btn-primary min-h-11' disabled={!term.trim() || !selected.length}>
            {_('Search')}
          </button>
        </div>
      </form>
      {catalogs.map((c) => {
        const rows = results[c.id];
        if (rows === undefined || c.disabled) return null;
        return (
          <section className='border-base-300 mb-3 border-t pt-3' key={c.id}>
            <h3 dir='auto' className='break-words font-semibold'>
              {c.name}
            </h3>
            <div role='status'>
              {rows === 'loading'
                ? _('Searching...')
                : !rows
                  ? _('Search unavailable')
                  : !rows.length
                    ? _('No results found')
                    : null}
            </div>
            {Array.isArray(rows) &&
              rows.map((row, i) => (
                <button
                  key={i}
                  className='hover:bg-base-200 flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-start'
                  onClick={() => onOpen({ ...c, url: row.url })}
                >
                  <span className='break-words'>{row.title}</span>
                  <span>{row.language}</span>
                </button>
              ))}
          </section>
        );
      })}
    </details>
  );
}
