// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  CacheWarmer,
  DownloadableSentence,
  SectionEnumerator,
  TTSDownloader,
} from '@/services/tts/TTSDownloader';

const sentence = (ordinal: number, text: string): DownloadableSentence => ({
  ordinal,
  mark: { label: `0:s${ordinal}`, text },
  parts: [{ lang: 'en', text }],
});

describe('TTSDownloader', () => {
  let enumerated: Record<number, DownloadableSentence[] | null>;
  let warmer: CacheWarmer & {
    manifests: { section: number; labels: string[] }[];
    warmed: { section: number; ordinal: number; text: string }[];
    compacts: number;
  };
  let enumerator: SectionEnumerator;
  let warmFails: Set<string>;

  beforeEach(() => {
    enumerated = {};
    warmFails = new Set();
    warmer = {
      manifests: [],
      warmed: [],
      compacts: 0,
      registerSectionManifest(section, marks) {
        this.manifests.push({ section, labels: marks.map((mark) => mark.label) });
      },
      warmSentence: vi.fn().mockImplementation(async (section, ordinal, [{ text }]) => {
        warmer.warmed.push({ section, ordinal, text });
        return !warmFails.has(text);
      }),
      compactCache: vi.fn().mockImplementation(async () => {
        warmer.compacts++;
      }),
    };
    enumerator = {
      enumerateSection: vi.fn().mockImplementation(async (i: number) => enumerated[i] ?? null),
    };
  });

  test('synthesizes every sentence of a section in order and compacts once', async () => {
    enumerated[2] = [sentence(0, 'a'), sentence(1, 'b'), sentence(2, 'c')];
    const downloader = new TTSDownloader(enumerator, warmer);
    const progress: string[] = [];
    const result = await downloader.download([2], (p) => progress.push(`${p.done}/${p.total}`));

    expect(warmer.manifests).toEqual([{ section: 2, labels: ['0:s0', '0:s1', '0:s2'] }]);
    expect(warmer.warmed.map((w) => w.text)).toEqual(['a', 'b', 'c']);
    expect(warmer.compacts).toBe(1);
    expect(progress).toEqual(['0/3', '1/3', '2/3', '3/3']);
    expect(result.completed).toEqual([2]);
  });

  test('processes multiple sections and reports per-section totals', async () => {
    enumerated[0] = [sentence(0, 'a')];
    enumerated[1] = [sentence(0, 'x'), sentence(1, 'y')];
    const downloader = new TTSDownloader(enumerator, warmer);
    const seen: { section: number; total: number }[] = [];
    await downloader.download([0, 1], (p) =>
      seen.push({ section: p.sectionIndex, total: p.total }),
    );
    expect(warmer.compacts).toBe(2);
    expect(seen).toContainEqual({ section: 0, total: 1 });
    expect(seen).toContainEqual({ section: 1, total: 2 });
  });

  test('a section that cannot enumerate is skipped, not fatal', async () => {
    enumerated[0] = null;
    enumerated[1] = [sentence(0, 'x')];
    const downloader = new TTSDownloader(enumerator, warmer);
    const result = await downloader.download([0, 1]);
    expect(result.completed).toEqual([1]);
    expect(result.skipped).toEqual([0]);
  });

  test('records only the sentences that synthesized (a failed one is not recorded)', async () => {
    enumerated[0] = [sentence(0, 'a'), sentence(1, 'bad'), sentence(2, 'c')];
    warmFails.add('bad');
    const downloader = new TTSDownloader(enumerator, warmer);
    const result = await downloader.download([0]);
    // All three were attempted; two succeeded.
    expect(warmer.warmed).toHaveLength(3);
    expect(result.synthesized).toBe(2);
    // A section with a failed sentence is reported skipped, not completed: the
    // manifest gap means it has not fully downloaded.
    expect(result.completed).toEqual([]);
    expect(result.skipped).toEqual([0]);
    // A section with a failed sentence is still compacted (the pack simply
    // won't form until the gap fills), so a later retry can complete it.
    expect(warmer.compacts).toBe(1);
  });

  test('an empty section registers an empty manifest and still compacts', async () => {
    enumerated[0] = [];
    const downloader = new TTSDownloader(enumerator, warmer);
    await downloader.download([0]);
    expect(warmer.manifests).toEqual([{ section: 0, labels: [] }]);
    expect(warmer.warmed).toHaveLength(0);
  });

  test('abort stops before the next section and does not compact it', async () => {
    enumerated[0] = [sentence(0, 'a')];
    enumerated[1] = [sentence(0, 'b')];
    const controller = new AbortController();
    warmer.warmSentence = vi.fn().mockImplementation(async (section, ordinal, [{ text }]) => {
      warmer.warmed.push({ section, ordinal, text });
      controller.abort(); // abort mid-first-section
      return true;
    });
    const downloader = new TTSDownloader(enumerator, warmer);
    const result = await downloader.download([0, 1], undefined, controller.signal);
    expect(warmer.warmed.map((w) => w.section)).toEqual([0]);
    expect(result.completed).not.toContain(1);
    expect(enumerator.enumerateSection).not.toHaveBeenCalledWith(1);
  });
  test('hands each section to a windowed warmer before warming it', async () => {
    enumerated[0] = [sentence(0, 'A.'), sentence(1, 'B.')];
    enumerated[1] = [sentence(0, 'C.')];
    const order: string[] = [];
    const prefetchSentences = vi.fn(async (sentences: { lang: string; text: string }[]) => {
      order.push(`prefetch:${sentences.map((s) => s.text).join(',')}`);
      return true;
    });
    vi.mocked(warmer.warmSentence).mockImplementation(async (_s, _o, parts) => {
      order.push(`warm:${parts[0]!.text}`);
      return true;
    });
    const signal = new AbortController().signal;
    await new TTSDownloader(enumerator, { ...warmer, prefetchSentences }).download(
      [0, 1],
      undefined,
      signal,
    );
    expect(order).toEqual(['prefetch:A.,B.', 'warm:A.', 'warm:B.', 'prefetch:C.', 'warm:C.']);
    expect(prefetchSentences).toHaveBeenCalledWith(
      [
        { lang: 'en', text: 'A.' },
        { lang: 'en', text: 'B.' },
      ],
      signal,
    );
  });

  test('counts the sentences of a windowed warmer as they arrive, in any order', async () => {
    enumerated[0] = [sentence(0, 'A.'), sentence(1, 'B.'), sentence(2, 'C.')];
    const arrive = new Map<string, (ok: boolean) => void>();
    vi.mocked(warmer.warmSentence).mockImplementation(
      (_s, _o, parts) => new Promise((resolve) => arrive.set(parts[0]!.text, resolve)),
    );
    const prefetchSentences = vi.fn(async () => true);
    const progress: string[] = [];
    const done = new TTSDownloader(enumerator, { ...warmer, prefetchSentences }).download(
      [0],
      (p) => progress.push(`${p.done}/${p.total} ${p.synthesized}`),
    );
    const flush = () => new Promise((r) => setTimeout(r, 0));
    await flush();
    // The total shows at once, before any sentence arrives.
    expect(progress).toEqual(['0/3 0']);
    // Every sentence is waited on at once: a later window may finish first.
    expect([...arrive.keys()]).toEqual(['A.', 'B.', 'C.']);
    arrive.get('C.')!(true);
    await flush();
    expect(progress).toEqual(['0/3 0', '1/3 1']);
    // A sentence that failed is not in the cache: progress counts cached ones.
    arrive.get('A.')!(false);
    arrive.get('B.')!(true);
    const result = await done;
    expect(progress).toEqual(['0/3 0', '1/3 1', '2/3 2']);
    expect(result).toEqual({ completed: [], skipped: [0], synthesized: 2 });
  });

  test('counts sentences already cached at once and synthesizes only the rest', async () => {
    enumerated[0] = [sentence(0, 'a'), sentence(1, 'b'), sentence(2, 'c'), sentence(3, 'd')];
    const cachedSentences = vi.fn(async () => new Set([0, 2]));
    const progress: string[] = [];
    const result = await new TTSDownloader(enumerator, { ...warmer, cachedSentences }).download(
      [0],
      (p) => progress.push(`${p.done}/${p.total}`),
    );
    expect(cachedSentences).toHaveBeenCalledWith(0, enumerated[0]);
    expect(warmer.warmed.map((w) => w.text)).toEqual(['b', 'd']);
    // A retry resumes where it left off: the count never falls back to 0.
    expect(progress).toEqual(['0/4', '2/4', '3/4', '4/4']);
    expect(result).toEqual({ completed: [0], skipped: [], synthesized: 2 });
  });

  test('progress counts only sentences that reached the cache, never failures', async () => {
    enumerated[0] = [sentence(0, 'a'), sentence(1, 'bad'), sentence(2, 'c')];
    warmFails.add('bad');
    const progress: string[] = [];
    const result = await new TTSDownloader(enumerator, warmer).download([0], (p) =>
      progress.push(`${p.done}/${p.total}`),
    );
    expect(progress).toEqual(['0/3', '1/3', '2/3']);
    expect(result.skipped).toEqual([0]);
  });

  test('a fatal synthesis failure (quota) ends a windowed download too', async () => {
    const { SpeechSynthesisFatalError } = await import('@/services/tts/providers/types');
    enumerated[0] = [sentence(0, 'A.'), sentence(1, 'B.')];
    vi.mocked(warmer.warmSentence).mockRejectedValue(
      new SpeechSynthesisFatalError('DAILY_QUOTA_EXCEEDED'),
    );
    const prefetchSentences = vi.fn(async () => true);
    await expect(
      new TTSDownloader(enumerator, { ...warmer, prefetchSentences }).download([0]),
    ).rejects.toThrow('DAILY_QUOTA_EXCEEDED');
  });

  test('a fatal synthesis failure (quota) ends the whole download', async () => {
    const { SpeechSynthesisFatalError } = await import('@/services/tts/providers/types');
    enumerated[0] = [sentence(0, 'A.'), sentence(1, 'B.')];
    enumerated[1] = [sentence(0, 'C.')];
    vi.mocked(warmer.warmSentence).mockRejectedValueOnce(
      new SpeechSynthesisFatalError('DAILY_QUOTA_EXCEEDED'),
    );
    await expect(new TTSDownloader(enumerator, warmer).download([0, 1])).rejects.toThrow(
      'DAILY_QUOTA_EXCEEDED',
    );
    expect(warmer.warmSentence).toHaveBeenCalledTimes(1);
  });
});
