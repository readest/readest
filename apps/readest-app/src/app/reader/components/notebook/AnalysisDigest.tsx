'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangleIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  LayersIcon,
  Loader2Icon,
  PlayIcon,
  RotateCwIcon,
  SparklesIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import type { BookDoc } from '@/libs/document';
import { askInChat } from '@/services/ai/askInChat';
import { estimateDigestRun } from '@/services/ai/digest/estimate';
import {
  DEFAULT_DIGEST_STYLE,
  type BookDigest,
  type ChapterDigest,
  type DigestCoverage,
  type DigestFailureReason,
  type DigestStyle,
  type VolumeDigest,
} from '@/services/ai/digest/types';
import { useAIAnalysisStore, type DigestRunState } from '@/store/aiAnalysisStore';
import { useReaderStore } from '@/store/readerStore';
import type { AppService } from '@/types/system';
import { writeTextToClipboard } from '@/utils/clipboard';
import { makeSafeFilename } from '@/utils/misc';
import { AnalysisForeshadowing } from './AnalysisForeshadowing';
import { AnalysisTimeline } from './AnalysisTimeline';
import { jumpToSection as goToSection, jumpToText as goToText } from './jumpToPassage';

interface AnalysisDigestProps {
  bookKey: string;
  bookHash: string;
  bookDoc: BookDoc | null;
  /** The section the reader is on; bounds a read-so-far digest. */
  sectionIndex: number;
  spoilerProtection: boolean;
  aiEnabled: boolean;
  canGenerate: boolean;
  onGenerate: (upToSection?: number, style?: DigestStyle) => void;
  /** Enables saving the digest as a Markdown file when the platform has it. */
  appService?: AppService | null;
}

type DigestScope = 'read-so-far' | 'full';

/** Which slice of the stored digest the panel shows. */
type DigestView = 'summary' | 'timeline' | 'foreshadowing';

type Translate = ReturnType<typeof useTranslation>;

/** Assemble the whole-book digest as Markdown so it renders like a report. */
export function bookDigestMarkdown(book: BookDigest, _: Translate): string {
  const sections: string[] = [`> ${book.logline}`];
  if (book.themes.length > 0) {
    sections.push(`## ${_('Themes')}\n${book.themes.map((theme) => `- ${theme}`).join('\n')}`);
  }
  if (book.characterArcs.length > 0) {
    const arcs = book.characterArcs
      .map((arc) => `- **${arc.name}**${arc.change ? ` — ${arc.change}` : ''}`)
      .join('\n');
    sections.push(`## ${_('Character arcs')}\n${arcs}`);
  }
  if (book.structure.length > 0) {
    const structure = book.structure
      .map((part) => `- **${part.part}**${part.summary ? ` — ${part.summary}` : ''}`)
      .join('\n');
    sections.push(`## ${_('Structure')}\n${structure}`);
  }
  if (book.threads.length > 0) {
    sections.push(
      `## ${_('Open threads')}\n${book.threads.map((thread) => `- ${thread}`).join('\n')}`,
    );
  }
  return sections.join('\n\n');
}

/** The whole digest as Markdown: book overview, then volumes and chapters. */
export function digestMarkdown(run: DigestRunState, _: Translate): string {
  const parts: string[] = [];
  if (run.book) parts.push(bookDigestMarkdown(run.book, _));

  if (run.volumes.length > 0) {
    const volumes = run.volumes.map((volume) => {
      const lines = [
        `### ${_('Chapters {{from}}–{{to}}', { from: volume.from + 1, to: volume.to + 1 })}`,
        volume.summary,
      ];
      if (volume.arcs.length > 0) lines.push(`${_('Arcs')}: ${volume.arcs.join('; ')}`);
      if (volume.characters.length > 0) {
        lines.push(
          `${_('Characters')}: ${volume.characters
            .map((character) => character.name + (character.change ? ` — ${character.change}` : ''))
            .join('; ')}`,
        );
      }
      if (volume.threads.length > 0) {
        lines.push(`${_('Open threads')}: ${volume.threads.join('; ')}`);
      }
      return lines.join('\n\n');
    });
    parts.push(`## ${_('Volumes')}\n\n${volumes.join('\n\n')}`);
  }

  if (run.chapters.length > 0) {
    const chapters = run.chapters.map((chapter) => {
      const lines = [`### [${chapter.sectionIndex + 1}] ${chapter.chapterTitle}`];
      if (chapter.status === 'failed') {
        lines.push(chapter.error || _('Unknown error'));
        return lines.join('\n\n');
      }
      lines.push(chapter.summary);
      if (chapter.characters.length > 0) {
        lines.push(
          `${_('Characters')}: ${chapter.characters
            .map((character) => character.name + (character.change ? ` — ${character.change}` : ''))
            .join('; ')}`,
        );
      }
      if (chapter.events.length > 0) {
        lines.push(`${_('Events')}: ${chapter.events.map((event) => event.text).join('; ')}`);
      }
      if (chapter.quotes.length > 0) {
        lines.push(chapter.quotes.map((quote) => `> ${quote}`).join('\n'));
      }
      return lines.join('\n\n');
    });
    parts.push(`## ${_('Chapters')}\n\n${chapters.join('\n\n')}`);
  }

  return parts.join('\n\n');
}

/**
 * Whole-book digest panel: generates the layered chapter → volume → book
 * summary through the analysis store and renders whatever is stored.
 */
export const AnalysisDigest: React.FC<AnalysisDigestProps> = ({
  bookKey,
  bookHash,
  bookDoc,
  sectionIndex,
  spoilerProtection,
  aiEnabled,
  canGenerate,
  onGenerate,
  appService,
}) => {
  const _ = useTranslation();
  const getView = useReaderStore((s) => s.getView);
  const run = useAIAnalysisStore((s) => s.digestRuns[bookHash]);
  const loadDigests = useAIAnalysisStore((s) => s.loadDigests);

  const digestViews: { id: DigestView; label: string }[] = [
    { id: 'summary', label: _('Summary') },
    { id: 'timeline', label: _('Timeline') },
    { id: 'foreshadowing', label: _('Foreshadowing') },
  ];

  const [scope, setScope] = useState<DigestScope>(() =>
    spoilerProtection ? 'read-so-far' : 'full',
  );
  const [confirmFull, setConfirmFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [view, setView] = useState<DigestView>('summary');
  const [style, setStyle] = useState<DigestStyle>(DEFAULT_DIGEST_STYLE);
  const upToSection = scope === 'read-so-far' ? sectionIndex : undefined;

  // A stored digest was written in one style; show that until the reader
  // picks another one for the next run.
  useEffect(() => {
    if (run?.book?.style) setStyle(run.book.style);
  }, [run?.book?.style]);

  useEffect(() => {
    if (!bookHash) return;
    if (upToSection === undefined) void loadDigests(bookHash);
    else void loadDigests(bookHash, upToSection);
  }, [bookHash, upToSection, loadDigests]);

  const estimate = useMemo(
    () => (bookDoc ? estimateDigestRun(bookDoc, upToSection) : null),
    [bookDoc, upToSection],
  );

  const jumpToSection = useCallback(
    (targetSection: number) => {
      goToSection(getView(bookKey), bookDoc, targetSection);
    },
    [bookDoc, bookKey, getView],
  );

  // Quotes are verbatim, so a section-scoped search finds the exact passage.
  // Events are model-written and may not exist word for word; they keep
  // jumping to the chapter start.
  const jumpToText = useCallback(
    (targetSection: number, quote: string) => {
      void goToText(getView(bookKey), bookDoc, targetSection, quote);
    },
    [bookDoc, bookKey, getView],
  );

  const handleGenerate = useCallback(() => {
    // A whole-book run from a partial position can reveal later chapters;
    // ask once, with the cost estimate, before spending the calls. Users who
    // turned spoiler protection off have already opted out of that warning.
    if (scope === 'full' && spoilerProtection && !run?.book) {
      setConfirmFull(true);
      return;
    }
    onGenerate(upToSection, style);
  }, [onGenerate, run?.book, scope, spoilerProtection, style, upToSection]);

  const switchScope = useCallback((next: DigestScope) => {
    setConfirmFull(false);
    setScope(next);
  }, []);

  const handleCopy = useCallback(async () => {
    if (!run?.book) return;
    const ok = await writeTextToClipboard(digestMarkdown(run, _));
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [_, run]);

  const handleSave = useCallback(async () => {
    if (!run?.book || !appService) return;
    const filename = `${makeSafeFilename(run.book.bookTitle)}-digest.md`;
    const ok = await appService.saveFile(filename, digestMarkdown(run, _), {
      mimeType: 'text/markdown',
    });
    if (!ok) return;
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }, [_, appService, run]);

  if (!aiEnabled) {
    return (
      <div className='text-base-content/50 flex h-full flex-col items-center justify-center gap-2 px-5 text-center'>
        <SparklesIcon className='text-base-content/30 size-7' />
        <h3 className='text-base-content text-sm font-medium'>{_('Whole-book digest')}</h3>
        <p className='text-xs'>{_('Enable AI in Settings')}</p>
      </div>
    );
  }

  const runningRun = run?.status === 'running' ? run : undefined;
  const running = runningRun !== undefined;
  const scopeToggle = (
    <div
      className='bg-base-200/60 flex shrink-0 gap-0.5 rounded-lg p-0.5'
      role='group'
      aria-label={_('Analysis scope')}
    >
      <button
        type='button'
        aria-pressed={scope === 'read-so-far'}
        disabled={running}
        onClick={() => switchScope('read-so-far')}
        className={
          scope === 'read-so-far'
            ? 'bg-base-100 text-base-content min-h-7 flex-1 rounded-md px-2 text-xs font-medium shadow-xs'
            : 'text-base-content/60 hover:text-base-content min-h-7 flex-1 rounded-md px-2 text-xs transition-colors'
        }
      >
        {_('Read so far')}
      </button>
      <button
        type='button'
        aria-pressed={scope === 'full'}
        disabled={running}
        onClick={() => switchScope('full')}
        className={
          scope === 'full'
            ? 'bg-base-100 text-base-content min-h-7 flex-1 rounded-md px-2 text-xs font-medium shadow-xs'
            : 'text-base-content/60 hover:text-base-content min-h-7 flex-1 rounded-md px-2 text-xs transition-colors'
        }
      >
        {_('Whole book')}
      </button>
    </div>
  );

  const styleRow = (
    <label className='text-base-content/50 flex items-center justify-between gap-2 text-[11px]'>
      {_('Summary style')}
      <select
        aria-label={_('Summary style')}
        className='bg-base-100 border-base-300 text-base-content rounded-md border px-1.5 py-0.5 text-xs'
        value={style}
        disabled={running}
        onChange={(event) => setStyle(event.target.value as DigestStyle)}
      >
        <option value='standard'>{_('Standard')}</option>
        <option value='brief'>{_('Brief')}</option>
        <option value='study'>{_('Study guide')}</option>
      </select>
    </label>
  );

  let body: React.ReactNode;
  if (confirmFull) {
    body = (
      <div className='border-warning/40 bg-warning/10 rounded-lg border px-3 py-3 text-xs leading-5'>
        <p className='text-base-content font-medium'>{_('Summarize the whole book?')}</p>
        <p className='text-base-content/65 mt-1'>
          {_('This summarizes the whole book, including chapters you have not read yet.')}
        </p>
        {estimate && estimate.totalCalls > 0 && (
          <p className='text-base-content/50 mt-1'>
            {_('About {{count}} model calls', { count: estimate.totalCalls })}
          </p>
        )}
        <div className='mt-2 flex items-center gap-2'>
          <Button
            size='sm'
            className='h-8 text-xs'
            onClick={() => {
              setConfirmFull(false);
              onGenerate(undefined, style);
            }}
          >
            {_('Continue')}
          </Button>
          <Button
            size='sm'
            variant='ghost'
            className='h-8 text-xs'
            onClick={() => setConfirmFull(false)}
          >
            {_('Cancel')}
          </Button>
        </div>
      </div>
    );
  } else if (runningRun) {
    body = <DigestProgress run={runningRun} />;
  } else if (run?.status === 'error') {
    body = (
      <DigestFailure
        title={_('Digest failed')}
        message={run.error || _('Unknown error')}
        onRetry={handleGenerate}
        canRetry={canGenerate}
      />
    );
  } else if (run?.status === 'cancelled') {
    body = (
      <div className='flex flex-col gap-3'>
        <DigestFailure
          title={_('Digest cancelled')}
          message={_('The digest was cancelled. Completed chapters are kept.')}
          onRetry={handleGenerate}
          canRetry={canGenerate}
        />
        {run.chapters.length > 0 && (
          <DigestCollections
            run={run}
            onJumpToSection={jumpToSection}
            onJumpToText={jumpToText}
            showVolumes={false}
          />
        )}
      </div>
    );
  } else if (run?.status === 'complete' && run.book) {
    body = (
      <div className='flex flex-col gap-4'>
        <div className='flex items-center justify-between gap-2'>
          <span className='text-base-content/45 text-[11px]'>
            {run.upToSection !== undefined ? _('Read so far') : _('Whole book')}
          </span>
          <div className='flex items-center gap-1'>
            <Button
              size='sm'
              variant='outline'
              className='h-8 px-2.5 text-xs'
              onClick={() => void handleCopy()}
            >
              {copied ? <CheckIcon className='size-3.5' /> : <CopyIcon className='size-3.5' />}
              {copied ? _('Copied') : _('Copy')}
            </Button>
            {appService && (
              <Button
                size='sm'
                variant='outline'
                className='h-8 px-2.5 text-xs'
                onClick={() => void handleSave()}
              >
                {saved ? <CheckIcon className='size-3.5' /> : <DownloadIcon className='size-3.5' />}
                {saved ? _('Saved') : _('Save')}
              </Button>
            )}
            <Button
              size='sm'
              variant='outline'
              className='h-8 px-2.5 text-xs'
              onClick={handleGenerate}
              disabled={!canGenerate}
            >
              <RotateCwIcon className='size-3.5' />
              {_('Regenerate')}
            </Button>
          </div>
        </div>
        {run.chapters.length > 0 && (
          <div
            className='bg-base-200/60 grid grid-cols-3 gap-0.5 rounded-lg p-0.5'
            role='group'
            aria-label={_('Digest view')}
          >
            {digestViews.map((item) => (
              <button
                key={item.id}
                type='button'
                aria-pressed={view === item.id}
                onClick={() => setView(item.id)}
                className={
                  view === item.id
                    ? 'bg-base-100 text-base-content min-h-7 rounded-md px-2 text-xs font-medium shadow-xs'
                    : 'text-base-content/60 hover:text-base-content min-h-7 rounded-md px-2 text-xs transition-colors'
                }
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
        {view === 'timeline' ? (
          <AnalysisTimeline chapters={run.chapters} onJumpToSection={jumpToSection} />
        ) : view === 'foreshadowing' ? (
          <AnalysisForeshadowing chapters={run.chapters} onJumpToSection={jumpToSection} />
        ) : (
          <>
            {run.coverage ? (
              <CoverageBanner coverage={run.coverage} />
            ) : (
              run.failedSections.length > 0 && (
                <p className='text-warning text-[11px]'>
                  {_('{{count}} chapters failed.', { count: run.failedSections.length })}
                </p>
              )
            )}
            <button
              type='button'
              onClick={() =>
                askInChat(
                  _('Summarize the key characters and unresolved threads in "{{title}}".', {
                    title: run.book!.bookTitle,
                  }),
                )
              }
              className='text-primary inline-flex items-center gap-1 self-start text-[11px] hover:underline'
            >
              <SparklesIcon className='size-3' />
              {_('Ask about this digest')}
            </button>
            <div className='prose prose-sm dark:prose-invert text-base-content max-w-none break-words'>
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {bookDigestMarkdown(run.book, _)}
              </ReactMarkdown>
            </div>
            <DigestCollections
              run={run}
              onJumpToSection={jumpToSection}
              onJumpToText={jumpToText}
              showVolumes
            />
          </>
        )}
      </div>
    );
  } else {
    body = (
      <div className='flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center'>
        <div className='bg-primary/10 rounded-full p-3'>
          <LayersIcon className='text-primary size-6' />
        </div>
        <div>
          <h3 className='text-base-content mb-1 text-sm font-medium'>{_('No digest yet')}</h3>
          <p className='text-base-content/50 text-xs'>
            {scope === 'read-so-far'
              ? _('Summarize the chapters you have read so far.')
              : _(
                  'Generate a layered summary of the whole book: chapter summaries, volume summaries, then one overview.',
                )}
          </p>
          {estimate && estimate.totalCalls > 0 && (
            <p className='text-base-content/40 mt-1 text-[11px]'>
              {_('About {{count}} model calls', { count: estimate.totalCalls })}
            </p>
          )}
          {run && run.chapters.length > 0 && (
            <p className='text-base-content/40 mt-1 text-[11px]'>
              {_('{{count}} chapters already summarized.', { count: run.chapters.length })}
            </p>
          )}
        </div>
        <Button size='sm' className='h-8 text-xs' onClick={handleGenerate} disabled={!canGenerate}>
          <PlayIcon className='size-3.5' />
          {_('Generate digest')}
        </Button>
      </div>
    );
  }

  return (
    <div className='flex min-h-full flex-col gap-3'>
      {scopeToggle}
      {styleRow}
      {run?.book && run.book.style !== style && (
        <p className='text-base-content/40 text-[11px]'>{_('Regenerate to apply this style.')}</p>
      )}
      {body}
    </div>
  );
};

const REASON_KEYS: Record<DigestFailureReason, string> = {
  'content-policy': '{{count}} sections blocked by content policy',
  'empty-response': '{{count}} sections returned an empty response',
  'parse-error': '{{count}} sections could not be parsed',
  transport: '{{count}} sections failed to call the model',
};

const REASON_LABELS: Record<DigestFailureReason, string> = {
  'content-policy': 'content policy',
  'empty-response': 'empty response',
  'parse-error': 'unparseable',
  transport: 'request failed',
};

function reasonLabel(reason: DigestFailureReason | undefined, _: Translate): string {
  return reason ? _(REASON_LABELS[reason]) : _('failed');
}

/**
 * Says how much of the book the digest actually covers. A digest built from a
 * filtered or broken subset must never look like a whole-book summary.
 */
function CoverageBanner({ coverage }: { coverage: DigestCoverage }) {
  const _ = useTranslation();
  const complete = coverage.failed.length === 0 && coverage.skipped === 0;
  const counts = new Map<DigestFailureReason, number>();
  for (const failure of coverage.failed) {
    counts.set(failure.reason, (counts.get(failure.reason) ?? 0) + 1);
  }

  return (
    <div
      className={
        complete
          ? 'border-success/30 bg-success/5 text-base-content/70 rounded-lg border px-3 py-2 text-xs leading-5'
          : 'border-warning/40 bg-warning/10 text-base-content/75 rounded-lg border px-3 py-2 text-xs leading-5'
      }
      data-digest-coverage={complete ? 'complete' : 'partial'}
      role={complete ? undefined : 'status'}
    >
      <div className='text-base-content flex items-center gap-1.5 font-medium'>
        {complete ? (
          <CheckCircle2Icon className='text-success size-3.5 shrink-0' />
        ) : (
          <AlertTriangleIcon className='text-warning size-3.5 shrink-0' />
        )}
        <span>
          {_('Covered {{completed}} of {{total}} sections', {
            completed: coverage.completed,
            total: coverage.total,
          })}
        </span>
      </div>
      {!complete && (
        <ul className='mt-1 space-y-0.5'>
          {[...counts.entries()].map(([reason, count]) => (
            <li key={reason}>{_(REASON_KEYS[reason], { count })}</li>
          ))}
          {coverage.skipped > 0 && (
            <li>{_('{{count}} sections had no extractable text', { count: coverage.skipped })}</li>
          )}
        </ul>
      )}
    </div>
  );
}

function DigestProgress({ run }: { run: DigestRunState }) {
  const _ = useTranslation();
  const phaseLabel =
    run.phase === 'volume'
      ? _('Merging volumes...')
      : run.phase === 'book'
        ? _('Writing the book digest...')
        : _('Summarizing chapters...');
  const unit = run.phase === 'volume' ? _('volumes') : _('chapters');
  const count = run.phase === 'book' ? null : `${run.done} / ${run.total} ${unit}`;
  const percent = run.total > 0 ? Math.round((run.done / run.total) * 100) : 0;

  return (
    <div className='flex flex-1 flex-col items-center justify-center gap-3 px-5 text-center'>
      <Loader2Icon className='text-primary size-7 animate-spin' />
      <div className='max-w-full'>
        <h3 className='text-base-content text-sm font-medium'>{phaseLabel}</h3>
        {count && <p className='text-base-content/55 mt-1 text-xs'>{count}</p>}
        {run.detail && (
          <p className='text-base-content/40 mt-1 truncate text-[11px]' title={run.detail}>
            {run.detail}
          </p>
        )}
      </div>
      {count && (
        <div
          className='bg-muted h-1.5 w-40 overflow-hidden rounded-full'
          role='progressbar'
          aria-label={phaseLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div
            className='bg-primary h-full transition-all duration-300'
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      <p className='text-base-content/35 text-[11px]'>
        {_('You can keep reading; the digest continues in the background.')}
      </p>
    </div>
  );
}

function DigestFailure({
  title,
  message,
  onRetry,
  canRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
  canRetry: boolean;
}) {
  const _ = useTranslation();
  return (
    <div className='flex flex-col items-center gap-2 px-5 py-6 text-center'>
      <div className='bg-warning/10 rounded-full p-3'>
        <AlertTriangleIcon className='text-warning size-6' />
      </div>
      <h3 className='text-base-content text-sm font-medium'>{title}</h3>
      <p className='text-base-content/55 max-h-32 overflow-y-auto text-xs leading-5'>{message}</p>
      {canRetry && (
        <Button size='sm' variant='outline' className='h-8 text-xs' onClick={onRetry}>
          <RotateCwIcon className='size-3.5' />
          {_('Retry')}
        </Button>
      )}
    </div>
  );
}

function DigestCollections({
  run,
  onJumpToSection,
  onJumpToText,
  showVolumes,
}: {
  run: DigestRunState;
  onJumpToSection: (sectionIndex: number) => void;
  onJumpToText: (sectionIndex: number, quote: string) => void;
  showVolumes: boolean;
}) {
  const _ = useTranslation();
  return (
    <div className='flex flex-col gap-3'>
      {showVolumes && run.volumes.length > 0 && (
        <section>
          <h3 className='text-base-content mb-1.5 text-xs font-semibold'>{_('Volumes')}</h3>
          <div className='flex flex-col gap-1.5'>
            {run.volumes.map((volume) => (
              <VolumeEntry key={volume.id} volume={volume} />
            ))}
          </div>
        </section>
      )}
      {run.chapters.length > 0 && (
        <section>
          <h3 className='text-base-content mb-1.5 text-xs font-semibold'>{_('Chapters')}</h3>
          <div className='flex flex-col gap-1.5'>
            {run.chapters.map((chapter) => (
              <ChapterEntry
                key={chapter.id}
                chapter={chapter}
                onJumpToSection={onJumpToSection}
                onJumpToText={onJumpToText}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function VolumeEntry({ volume }: { volume: VolumeDigest }) {
  const _ = useTranslation();
  return (
    <details className='border-base-300/70 bg-base-100 rounded-lg border'>
      <summary className='text-base-content cursor-pointer px-2.5 py-2 text-xs font-medium'>
        {_('Chapters {{from}}–{{to}}', { from: volume.from + 1, to: volume.to + 1 })}
      </summary>
      <div className='border-base-300/60 text-base-content/70 space-y-1.5 border-t px-2.5 py-2 text-xs leading-5'>
        <p>{volume.summary}</p>
        {volume.arcs.length > 0 && (
          <p>
            <span className='text-base-content/50'>{_('Arcs')}: </span>
            {volume.arcs.join('; ')}
          </p>
        )}
        {volume.characters.length > 0 && (
          <p>
            <span className='text-base-content/50'>{_('Characters')}: </span>
            {volume.characters.map((c) => `${c.name} — ${c.change}`).join('; ')}
          </p>
        )}
        {volume.threads.length > 0 && (
          <p>
            <span className='text-base-content/50'>{_('Open threads')}: </span>
            {volume.threads.join('; ')}
          </p>
        )}
      </div>
    </details>
  );
}

function ChapterEntry({
  chapter,
  onJumpToSection,
  onJumpToText,
}: {
  chapter: ChapterDigest;
  onJumpToSection: (sectionIndex: number) => void;
  onJumpToText: (sectionIndex: number, quote: string) => void;
}) {
  const _ = useTranslation();
  const failed = chapter.status === 'failed';
  return (
    <details className='border-base-300/70 bg-base-100 rounded-lg border' data-chapter-digest>
      <summary className='text-base-content cursor-pointer px-2.5 py-2 text-xs font-medium'>
        <span className='text-base-content/45 mr-1'>[{chapter.sectionIndex + 1}]</span>
        {chapter.chapterTitle}
        {failed && (
          <span className='text-warning ml-1'>({reasonLabel(chapter.failureReason, _)})</span>
        )}
      </summary>
      <div className='border-base-300/60 text-base-content/70 space-y-2 border-t px-2.5 py-2 text-xs leading-5'>
        {failed ? (
          <div className='text-warning space-y-0.5'>
            <p className='font-medium'>{reasonLabel(chapter.failureReason, _)}</p>
            <p className='text-base-content/60'>{chapter.error || _('Unknown error')}</p>
          </div>
        ) : (
          <>
            <p>{chapter.summary}</p>
            {chapter.characters.length > 0 && (
              <div className='space-y-1'>
                <p className='text-base-content/50 text-[11px] font-medium'>{_('Characters')}</p>
                <ul className='space-y-0.5'>
                  {chapter.characters.map((character, index) => (
                    <li key={`${character.name}-${index}`}>
                      <button
                        type='button'
                        onClick={() => onJumpToText(chapter.sectionIndex, character.name)}
                        className='text-primary hover:underline'
                      >
                        {character.name}
                      </button>
                      {character.change && (
                        <span className='text-base-content/60'> — {character.change}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {chapter.quotes.length > 0 && (
              <div className='space-y-1'>
                <p className='text-base-content/50 text-[11px] font-medium'>{_('Quotes')}</p>
                <ul className='space-y-1'>
                  {chapter.quotes.map((quote, index) => (
                    <li key={`quote-${index}`}>
                      <button
                        type='button'
                        onClick={() => onJumpToText(chapter.sectionIndex, quote)}
                        className='text-base-content/70 hover:text-base-content text-left italic'
                      >
                        “{quote}”
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {chapter.events.length > 0 && (
              <div className='flex flex-wrap gap-1'>
                {chapter.events.map((event, index) => (
                  <button
                    key={`${index}-${event.text.slice(0, 12)}`}
                    type='button'
                    onClick={() => onJumpToSection(chapter.sectionIndex)}
                    className='border-base-300 hover:border-primary/40 hover:bg-base-200/60 rounded-md border px-1.5 py-0.5 text-left text-[11px]'
                  >
                    {event.text}
                  </button>
                ))}
              </div>
            )}
            <div className='flex items-center gap-3'>
              <button
                type='button'
                onClick={() => onJumpToSection(chapter.sectionIndex)}
                className='text-primary inline-flex items-center gap-1 text-[11px] hover:underline'
              >
                <BookOpenIcon className='size-3' />
                {_('Go to chapter')}
              </button>
              <button
                type='button'
                onClick={() =>
                  askInChat(
                    _('What happened in chapter {{index}} "{{title}}", and why does it matter?', {
                      index: chapter.sectionIndex + 1,
                      title: chapter.chapterTitle,
                    }),
                  )
                }
                className='text-primary inline-flex items-center gap-1 text-[11px] hover:underline'
              >
                <SparklesIcon className='size-3' />
                {_('Ask about this chapter')}
              </button>
            </div>
          </>
        )}
      </div>
    </details>
  );
}
