/**
 * iOS gives a name its focus back when the list a tap opened closes, and
 * matches :focus-visible then. The ring is for the keyboard only.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

const { default: LyricSpeaker } = await import('@/app/reader/components/tts/LyricSpeaker');
await import('@/styles/globals.css');

afterEach(cleanup);

const hasRing = () =>
  getComputedStyle(screen.getByLabelText('Change Speaker').parentElement!).boxShadow.includes(
    ' 2px',
  );

it('a name shows a focus ring for the keyboard, and none after a tap', () => {
  const tom = { id: 't', name: 'Tom', aliases: [], voices: {} };
  render(
    <LyricSpeaker
      speech={{ speaker: tom, paragraph: 'p', quotes: [0] }}
      characters={[tom]}
      onPick={() => {}}
    />,
  );
  const name = screen.getByLabelText('Change Speaker');
  name.focus();
  expect(name.matches(':focus-visible')).toBe(true);
  expect(hasRing()).toBe(true);

  name.blur();
  fireEvent.pointerDown(name);
  name.focus();
  expect(name.matches(':focus-visible')).toBe(true);
  expect(hasRing()).toBe(false);

  fireEvent.keyUp(name, { key: 'Tab' });
  expect(hasRing()).toBe(true);
});
