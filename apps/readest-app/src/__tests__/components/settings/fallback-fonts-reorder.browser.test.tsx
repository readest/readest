// jsdom gives every row the same place, so a drag there never passes one.
import { afterEach, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string, options?: Record<string, string>) =>
    value.replace(/{{(\w+)}}/g, (_, name) => options?.[name] ?? ''),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));

import FallbackFonts from '@/components/settings/FallbackFonts';

const onChange = vi.fn();
const Panel = () => {
  const [fonts, setFonts] = useState(['Plane 0', 'Plane 2', 'Plane 3']);
  return (
    <FallbackFonts
      fonts={fonts}
      options={['Plane 0', 'Plane 2', 'Plane 3', 'Plane 15']}
      moreOptions={[]}
      onChange={(next) => {
        onChange(next);
        setFonts(next);
      }}
    />
  );
};
const handle = (font: string) => screen.getByRole('button', { name: `Drag to reorder ${font}` });
const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

afterEach(() => {
  cleanup();
  onChange.mockClear();
});

it('reorders the fonts with the keyboard', async () => {
  render(<Panel />);
  handle('Plane 0').focus();
  for (const key of ['{ }', '{ArrowDown}', '{ArrowDown}', '{ }']) {
    await userEvent.keyboard(key);
    await settled();
  }
  expect(onChange.mock.calls).toEqual([[['Plane 2', 'Plane 3', 'Plane 0']]]);
});

it('reorders the fonts by dragging a handle', async () => {
  render(<Panel />);
  await userEvent.dragAndDrop(handle('Plane 3'), handle('Plane 0'), { steps: 10 });
  await settled();
  expect(onChange.mock.calls).toEqual([[['Plane 3', 'Plane 0', 'Plane 2']]]);
});
