import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
}));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: vi.fn(), on: vi.fn(), off: vi.fn() },
}));

import TTSLyricsView from '@/app/reader/components/tts/TTSLyricsView';

const PROPS = {
  lines: ['门开了。', '“走吧。”'],
  activeIndex: 1,
  loopRange: null,
  buffering: false,
  isEink: false,
  onGetLyricPage: async () => null,
  onPlayFrom: async () => {},
};

const FRAGMENTS = [
  {
    fragments: [
      {
        text: '门开了。',
        speaker: '',
        roleId: '',
        isNarration: true,
        continuation: false,
        markName: '0',
      },
    ],
  },
  {
    fragments: [
      {
        text: '“走吧。”',
        speaker: '林岚',
        roleId: 'c1',
        isNarration: false,
        continuation: false,
        markName: '1',
      },
    ],
  },
];

describe('TTSLyricsView multi-role fragments', () => {
  afterEach(() => cleanup());

  test('highlights only the spoken text, not the speaker tag row', () => {
    const { container } = render(
      <TTSLyricsView
        {...PROPS}
        fragments={FRAGMENTS}
        activeMark='1'
        roleColorKeys={{ c1: 'blue' }}
      />,
    );
    const sounding = container.querySelector('[data-fragment-sounding="true"]');
    expect(sounding?.textContent).toBe('“走吧。”');
    // The highlight bed + padding live on the spoken text only.
    expect(sounding?.className).toContain('not-eink:bg-base-200/70');
    expect(sounding?.className).toContain('rounded-lg px-2 -mx-2');
    // The tag row above stays outside the highlight.
    const tagRow = sounding?.previousElementSibling;
    expect(tagRow?.textContent).toBe('林岚');
    expect(tagRow?.className).not.toContain('bg-base-200/70');
    // The line container itself no longer draws a highlight bed in fragment mode.
    const line = sounding?.closest('[data-lyric-line]');
    expect(line?.className).not.toContain('not-eink:bg-base-200 ');
  });

  test('highlights only the sounding run inside a split sentence', () => {
    const { container, rerender } = render(
      <TTSLyricsView
        {...PROPS}
        fragments={[
          FRAGMENTS[0]!,
          {
            fragments: [
              {
                text: '林岚说道：',
                speaker: '',
                roleId: '',
                isNarration: true,
                continuation: false,
                markName: '1',
              },
              {
                text: '“走吧。”',
                speaker: '林岚',
                roleId: 'c1',
                isNarration: false,
                continuation: false,
                markName: '1~1',
              },
            ],
          },
        ]}
        activeMark='1~1'
        roleColorKeys={{ c1: 'blue' }}
      />,
    );
    const sounding = container.querySelectorAll('[data-fragment-sounding="true"]');
    expect(sounding).toHaveLength(1);
    expect(sounding[0]?.textContent).toBe('“走吧。”');
    const leadIn = container.querySelector('[data-lyric-fragment="1"]');
    expect(leadIn?.getAttribute('data-fragment-sounding')).toBeNull();
    expect(leadIn?.textContent).toBe('林岚说道：');

    // The engine reports the first run under the parent mark name.
    rerender(
      <TTSLyricsView
        {...PROPS}
        fragments={[
          FRAGMENTS[0]!,
          {
            fragments: [
              {
                text: '林岚说道：',
                speaker: '',
                roleId: '',
                isNarration: true,
                continuation: false,
                markName: '1',
              },
              {
                text: '“走吧。”',
                speaker: '林岚',
                roleId: 'c1',
                isNarration: false,
                continuation: false,
                markName: '1~1',
              },
            ],
          },
        ]}
        activeMark='1'
        roleColorKeys={{ c1: 'blue' }}
      />,
    );
    expect(container.querySelector('[data-fragment-sounding="true"]')?.textContent).toBe(
      '林岚说道：',
    );
  });

  test('keeps the original sentence-level rendering without fragments', () => {
    const { container } = render(<TTSLyricsView {...PROPS} />);
    const line = container.querySelector('[data-lyric-line][aria-current="true"]');
    expect(line?.className).toContain('not-eink:bg-base-200');
    expect(container.querySelector('[data-fragment-sounding]')).toBeNull();
  });
});
