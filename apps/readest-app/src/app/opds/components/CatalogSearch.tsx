import { useEffect, useRef, useState } from 'react';
import { isOPDSCatalog } from 'foliate-js/opds.js';
import { MdChevronRight, MdExpandMore } from 'react-icons/md';
import type { OPDSCatalog, OPDSPublication, OPDSSearch } from '@/types/opds';
import { useTranslation } from '@/hooks/useTranslation';
import { getOPDSLocalizedText } from '@/services/opds/metadata';
import SearchInput from '@/components/SearchInput';
import { isSameOrigin } from '../utils/opdsAuth';
import {
  expandOPDSSearchTemplate,
  isSearchLink,
  normalizeOpenSearchTemplates,
  parseOPDSXML,
  resolveURL,
  MIME,
} from '../utils/opdsUtils';

type Hit = { title: string; language?: string; url: string };
/** `allURL` is the catalog's own list of results, when it has more pages. */
type Results = { hits: Hit[]; allURL?: string };

/** The feed or full entry a result links to. An alternate is often its web page instead. */
const findDetailHref = ({ links }: OPDSPublication): string | undefined => {
  const find = (rel: string, untyped: boolean) =>
    links?.find((l) => [l.rel].flat().includes(rel) && (l.type ? isOPDSCatalog(l.type) : untyped))
      ?.href;
  return find('subsection', true) ?? find('alternate', false);
};

// Editing a catalog keeps its id, and an old result would then open with the
// new server's credentials.
const resultKey = (catalog: OPDSCatalog) => `${catalog.id} ${catalog.url}`;

async function search(catalog: OPDSCatalog, query: string, signal: AbortSignal): Promise<Results> {
  const { fetchFeed, getNextPageUrl, readFeed, requestCatalog } = await import(
    '@/services/opds/feedChecker'
  );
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
  const res = await requestCatalog(url, catalog, signal);
  // Some catalogs answer a search without matches with a 404.
  if (res.status === 404) return { hits: [] };
  const result = await readFeed(res, url, catalog, signal);
  if (!result) throw new Error('Search unavailable');
  const hits: Hit[] = [];
  for (const group of [result.feed, ...(result.feed.groups ?? [])]) {
    for (const entry of group.navigation ?? []) {
      if (entry.href && entry.title)
        hits.push({ title: entry.title, url: resolveURL(entry.href, result.baseURL) });
    }
    for (const item of group.publications ?? []) {
      const { title, language } = item.metadata;
      const detail = findDetailHref(item);
      hits.push({
        title: getOPDSLocalizedText(title) || catalog.name,
        language: Array.isArray(language) ? language.join(', ') : language,
        url: detail ? resolveURL(detail, result.baseURL) : url,
      });
    }
  }
  return { hits, allURL: getNextPageUrl(result.feed) && url };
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
  const [results, setResults] = useState<Record<string, Results | null | 'loading'>>({});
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
      const update = (value: Results | null | 'loading') => {
        if (!controller.signal.aborted)
          setResults((prev) => ({ ...prev, [resultKey(catalog)]: value }));
      };
      update('loading');
      search(catalog, term.trim(), controller.signal).then(update, () => update(null));
    }
  };
  // The browser sends a saved catalog's password to any address it is opened
  // at, so an address on another server opens like one typed in.
  const openResult = (catalog: OPDSCatalog, url: string) =>
    onOpen({ ...catalog, url, id: isSameOrigin(catalog.url, url) ? catalog.id : '' });

  return (
    <details
      className='group eink-bordered border-base-300 mb-4 rounded-lg border px-3'
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) reset();
      }}
    >
      <summary className='flex cursor-pointer list-none items-center justify-between gap-2 py-3 font-medium [&::-webkit-details-marker]:hidden'>
        {_('Search Catalogs')}
        <MdExpandMore
          aria-hidden='true'
          className='h-5 w-5 shrink-0 group-open:rotate-180 motion-safe:transition-transform'
        />
      </summary>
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
          <SearchInput
            aria-label={_('Search')}
            placeholder={_('Title, Author, Tag, etc...')}
            className='input eink-bordered min-h-11 min-w-0 flex-1'
            value={term}
            onChange={(value) => {
              reset();
              setTerm(value);
            }}
          />
          <button className='btn btn-contrast min-h-11' disabled={!term.trim() || !selected.length}>
            {_('Search')}
          </button>
        </div>
      </form>
      {catalogs.map((c) => {
        const found = results[resultKey(c)];
        if (found === undefined || c.disabled) return null;
        const { hits = [], allURL } = found && found !== 'loading' ? found : {};
        return (
          <section className='border-base-300 mb-3 border-t pt-3' key={c.id}>
            <h3 dir='auto' className='break-words font-semibold'>
              {c.name}
            </h3>
            <div role='status'>
              {found === 'loading'
                ? _('Searching...')
                : !found
                  ? _('Search unavailable')
                  : !hits.length
                    ? _('No results found')
                    : null}
            </div>
            {hits.map((hit, i) => (
              <button
                key={i}
                className='hover:bg-base-200 flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-start'
                onClick={() => openResult(c, hit.url)}
              >
                <span className='break-words'>{hit.title}</span>
                <span>{hit.language}</span>
              </button>
            ))}
            {allURL && (
              <button
                className='hover:bg-base-200 flex min-h-11 w-full items-center gap-1 rounded-lg px-2 text-start text-sm font-medium'
                onClick={() => openResult(c, allURL)}
              >
                {_('View All')}
                <MdChevronRight aria-hidden='true' className='h-4 w-4 rtl:-scale-x-100' />
              </button>
            )}
          </section>
        );
      })}
    </details>
  );
}
