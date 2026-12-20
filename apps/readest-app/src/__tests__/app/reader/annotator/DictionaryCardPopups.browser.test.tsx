/**
 * A dictionary can open popups of its own inside an entry. A tap that opens one
 * must not fold the card over it. What a tap opens depends on real layout,
 * hover and label activation, so this runs as a browser test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import type { DictionaryProvider } from '@/services/dictionaries/types';

vi.mock('@/components/Dialog', () => ({
  default: ({ children }: { children: ReactNode }) => (
    <dialog open>
      <div className='modal-box'>{children}</div>
    </dialog>
  ),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/services/tts/wordPronouncer', () => ({
  pronounceWord: vi.fn(),
  warmWordAudio: vi.fn(),
  cancelWordPronounce: vi.fn(),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: vi.fn() }, appService: {} }),
}));

const ENTRY = `
  <style>
    .pop { display: none; }
    .tip:hover .pop, .other { display: block; }
    :is(.word, .term):hover + .pop { display: block; }
    div > :hover > .pop { display: block; }
    :is(i, :not(*)):hover .pop { display: block; }
    #more { display: none; }
    #more:checked ~ .pop { display: block; }
    .plain:hover b { color: red; }
  </style>
  <p>${'An entry longer than the folded card shows. '.repeat(30)}</p>
  <p><span class="tip">Hover word<span class="pop">hover popup</span></span></p>
  <p><input type="checkbox" id="more"><label for="more">Label word</label><span class="pop">label popup</span></p>
  <p><span class="term">Term word</span><span class="pop">term popup</span></p>
  <div><span class="child">Child word<span class="pop">child popup</span></span></div>
  <details><summary>Summary word</summary><span class="note">details popup</span></details>
  <p class="plain">Plain <b>text</b></p>`;

// An MDict entry lives in a shadow root, as mdictProvider renders it.
const mdict: DictionaryProvider = {
  id: 'mdict:popups',
  kind: 'mdict',
  label: 'Popups',
  async lookup(word, ctx) {
    const host = document.createElement('div');
    host.className = 'dict-shadow-host';
    host.attachShadow({ mode: 'open' }).innerHTML = ENTRY;
    ctx.container.append(host);
    return { ok: true, headword: word, sourceLabel: 'Popups' };
  },
};
vi.mock('@/services/dictionaries/registry', () => ({
  getEnabledProviders: () => [mdict],
  __resetRegistryForTests: vi.fn(),
  evictProvider: vi.fn(),
}));

const { default: DictionarySheet } = await import(
  '@/app/reader/components/annotator/DictionarySheet'
);
await import('@/styles/globals.css');

afterEach(() => cleanup());

const openCard = async () => {
  render(<DictionarySheet word='beginning' onDismiss={() => {}} />);
  await screen.findByText('Popups');
  const card = screen.getByTestId('dict-card');
  const expanded = () => card.getAttribute('aria-expanded');
  await waitFor(() => expect(expanded()).toBe('true'));
  const entry = card.querySelector('.dict-shadow-host')!.shadowRoot!;
  const find = (selector: string) => entry.querySelector<HTMLElement>(selector)!;
  return { expanded, find };
};

describe('dictionary card — popups inside an entry', () => {
  it.each([
    ['a hover popup', '.tip', '.tip .pop'],
    ['a popup next to the word', '.term', '.term + .pop'],
    ['a popup in any hovered child', '.child', '.child .pop'],
    ['a label and checkbox popup', 'label', '#more ~ .pop'],
    ['a details block', 'summary', '.note'],
  ])('keeps the card open when a tap opens %s', async (_name, trigger, popup) => {
    const { expanded, find } = await openCard();
    expect(find(popup).checkVisibility()).toBe(false);

    await userEvent.click(find(trigger));

    await waitFor(() => expect(find(popup).checkVisibility()).toBe(true));
    expect(expanded()).toBe('true');
  });

  it.each([
    ['summary', 'summary'],
    ['label', 'label'],
  ])('unfolds a folded card when its %s is tapped', async (_name, trigger) => {
    const { expanded, find } = await openCard();
    await userEvent.click(find('.plain'));
    await waitFor(() => expect(expanded()).toBe('false'));

    find(trigger).click();

    await waitFor(() => expect(expanded()).toBe('true'));
  });

  it('still folds the card when plain text is tapped', async () => {
    const { expanded, find } = await openCard();

    await userEvent.click(find('.plain'));

    await waitFor(() => expect(expanded()).toBe('false'));
  });
});
