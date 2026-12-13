// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  alignEbookChapters,
  collectAllChapterIds,
  collectCandidateChapterIds,
  collectLeafChapterIds,
  collectTopLevelChapterIds,
} from '@/services/bookorbit/pairing';
import type { TOCItem } from '@/libs/document';

// The real TOC of the Standard Ebooks "Adventures of Sherlock Holmes" that is
// paired with a 12-part LibriVox recording: front matter, twelve stories with
// one of them split into sub-sections, then back matter.
const toc: TOCItem[] = [
  { label: 'Titlepage', href: 'text/titlepage.xhtml' },
  { label: 'Imprint', href: 'text/imprint.xhtml' },
  {
    label: 'A Scandal in Bohemia',
    href: 'text/a-scandal-in-bohemia.xhtml',
    subitems: [
      { label: 'I', href: 'text/a-scandal-in-bohemia.xhtml#i' },
      { label: 'II', href: 'text/a-scandal-in-bohemia.xhtml#ii' },
      { label: 'III', href: 'text/a-scandal-in-bohemia.xhtml#iii' },
    ],
  },
  ...[
    'the-redheaded-league',
    'a-case-of-identity',
    'the-boscombe-valley-mystery',
    'the-five-orange-pips',
    'the-man-with-the-twisted-lip',
    'the-adventure-of-the-blue-carbuncle',
    'the-adventure-of-the-speckled-band',
    'the-adventure-of-the-engineers-thumb',
    'the-adventure-of-the-noble-bachelor',
    'the-adventure-of-the-beryl-coronet',
    'the-adventure-of-the-copper-beeches',
  ].map((slug) => ({ label: slug, href: `text/${slug}.xhtml` })),
  { label: 'Colophon', href: 'text/colophon.xhtml' },
  { label: 'Uncopyright', href: 'text/uncopyright.xhtml' },
] as TOCItem[];

describe('collectTopLevelChapterIds', () => {
  // A sub-section of a story is never its own audio chapter; flattening them
  // in is what made the ebook list longer than the recording.
  it('ignores sub-sections nested under a chapter', () => {
    const ids = collectTopLevelChapterIds(toc);

    expect(ids).toHaveLength(16);
    expect(ids.some((id) => id.includes('#'))).toBe(false);
  });
});

describe('alignEbookChapters', () => {
  it('drops front and back matter to meet the recording exactly', () => {
    const aligned = alignEbookChapters(collectTopLevelChapterIds(toc), 12);

    expect(aligned).toHaveLength(12);
    expect(aligned[0]).toBe('text/a-scandal-in-bohemia.xhtml');
    expect(aligned[11]).toBe('text/the-adventure-of-the-copper-beeches.xhtml');
  });

  it('leaves an already-matching list untouched', () => {
    const ids = ['a', 'b', 'c'];

    expect(alignEbookChapters(ids, 3)).toEqual(ids);
  });

  // Trimming is only ever allowed to *reach* an exact match. If it cannot,
  // the caller must not map: a near-miss alignment narrates the wrong text.
  it('gives up rather than trimming to an approximate fit', () => {
    expect(alignEbookChapters(collectTopLevelChapterIds(toc), 7)).toEqual([]);
    expect(alignEbookChapters(['a', 'b'], 5)).toEqual([]);
  });

  it('never trims a real chapter just because the count is close', () => {
    // Four stories, no matter: nothing here is front matter, so a request for
    // three must fail rather than dropping a story.
    expect(alignEbookChapters(['s1', 's2', 's3', 's4'], 3)).toEqual([]);
  });
});

describe('Japanese EPUB3 front/back matter, #fragment stripping, and nested TOC (#8684)', () => {
  it('filters EBPAJ Japanese front/back matter filenames including #fragment suffixes', () => {
    const ids = [
      'xhtml/p-cover.xhtml#top',
      'xhtml/p-fmatter-001.xhtml',
      'xhtml/p-titlepage.xhtml#tp',
      'xhtml/p-toc-001.xhtml#toc',
      'xhtml/p-001.xhtml#ch1',
      'xhtml/p-002.xhtml#ch2',
      'xhtml/p-003.xhtml#ch3',
      'xhtml/p-caution.xhtml',
      'xhtml/p-colophon.xhtml#col',
      'xhtml/p-ad-001.xhtml',
    ];
    expect(alignEbookChapters(ids, 3)).toEqual([
      'xhtml/p-001.xhtml#ch1',
      'xhtml/p-002.xhtml#ch2',
      'xhtml/p-003.xhtml#ch3',
    ]);
  });

  it('descends into container-only TOC nodes without href in collectTopLevelChapterIds', () => {
    const nestedToc: TOCItem[] = [
      { label: '表紙', href: 'xhtml/p-cover.xhtml' },
      {
        label: '本編',
        href: '',
        subitems: [
          { label: '第一章', href: 'xhtml/p-001.xhtml#toc-001' },
          { label: '第二章', href: 'xhtml/p-002.xhtml#toc-002' },
        ],
      },
      { label: '奥付', href: 'xhtml/p-colophon.xhtml' },
    ] as TOCItem[];

    const topIds = collectTopLevelChapterIds(nestedToc);
    expect(topIds).toEqual([
      'xhtml/p-cover.xhtml',
      'xhtml/p-001.xhtml#toc-001',
      'xhtml/p-002.xhtml#toc-002',
      'xhtml/p-colophon.xhtml',
    ]);
    expect(alignEbookChapters(topIds, 2)).toEqual([
      'xhtml/p-001.xhtml#toc-001',
      'xhtml/p-002.xhtml#toc-002',
    ]);
  });

  it('produces leaf and flattened candidates for part-grouped hierarchical TOCs', () => {
    const partToc: TOCItem[] = [
      { label: '表紙', href: 'xhtml/p-cover.xhtml' },
      {
        label: '第一部',
        href: 'xhtml/p-part1.xhtml',
        subitems: [
          { label: '第一章', href: 'xhtml/p-001.xhtml' },
          { label: '第二章', href: 'xhtml/p-002.xhtml' },
        ],
      },
      {
        label: '第二部',
        href: 'xhtml/p-part2.xhtml',
        subitems: [
          { label: '第三章', href: 'xhtml/p-003.xhtml' },
          { label: '第四章', href: 'xhtml/p-004.xhtml' },
        ],
      },
      { label: '奥付', href: 'xhtml/p-colophon.xhtml' },
    ] as TOCItem[];

    expect(collectLeafChapterIds(partToc)).toEqual([
      'xhtml/p-cover.xhtml',
      'xhtml/p-001.xhtml',
      'xhtml/p-002.xhtml',
      'xhtml/p-003.xhtml',
      'xhtml/p-004.xhtml',
      'xhtml/p-colophon.xhtml',
    ]);
    const candidates = collectCandidateChapterIds(partToc);
    expect(candidates).toHaveLength(3);
    // Leaf candidate aligns cleanly to 4 audio chapters
    expect(alignEbookChapters(candidates[1]!, 4)).toEqual([
      'xhtml/p-001.xhtml',
      'xhtml/p-002.xhtml',
      'xhtml/p-003.xhtml',
      'xhtml/p-004.xhtml',
    ]);
    // Flattened candidate aligns cleanly to 6 audio chapters (including parts)
    expect(alignEbookChapters(candidates[2]!, 6)).toEqual([
      'xhtml/p-part1.xhtml',
      'xhtml/p-001.xhtml',
      'xhtml/p-002.xhtml',
      'xhtml/p-part2.xhtml',
      'xhtml/p-003.xhtml',
      'xhtml/p-004.xhtml',
    ]);
  });

  it('refuses exact-length alignment when leading or trailing entries are matter (#8684)', () => {
    expect(
      alignEbookChapters(
        [
          'xhtml/p-cover.xhtml',
          'xhtml/p-part1.xhtml',
          'xhtml/p-part2.xhtml',
          'xhtml/p-colophon.xhtml',
        ],
        4,
      ),
    ).toEqual([]);
  });

  it('normalizes numeric prefixes, underscores, navigation-documents, and Windows separators (#8684)', () => {
    const ids = [
      'xhtml\\000_cover.xhtml',
      'xhtml/01_toc.xhtml',
      'xhtml/title_page.xhtml',
      'xhtml/front_matter_01.xhtml',
      'xhtml/navigation-documents.xhtml',
      'xhtml/01_chapter_01.xhtml',
      'xhtml/02_chapter_02.xhtml',
      'xhtml/99_back_matter.xhtml',
    ];
    expect(alignEbookChapters(ids, 2)).toEqual([
      'xhtml/01_chapter_01.xhtml',
      'xhtml/02_chapter_02.xhtml',
    ]);
  });

  it('keeps intra-document #fragment sub-sections collapsed in leaf and flattened candidates (#8684)', () => {
    expect(collectLeafChapterIds(toc)).toEqual(collectTopLevelChapterIds(toc));
    expect(collectAllChapterIds(toc)).toEqual(collectTopLevelChapterIds(toc));
    expect(collectCandidateChapterIds(toc)).toHaveLength(1);
  });
});
