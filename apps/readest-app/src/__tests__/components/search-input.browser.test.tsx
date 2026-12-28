import { useState } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

const { default: SearchInput } = await import('@/components/SearchInput');
await import('@/styles/globals.css');

afterEach(cleanup);

const onSubmit = vi.fn();

const Form = () => {
  const [query, setQuery] = useState('');
  return (
    <form
      className='flex w-72 gap-2'
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <SearchInput
        className='input eink-bordered h-10 min-w-0 flex-1'
        aria-label='Search'
        value={query}
        onChange={setQuery}
      />
      <button className='btn btn-contrast h-10 min-h-10 shrink-0'>Go</button>
    </form>
  );
};

it('clears the search with a button of its own', async () => {
  render(<Form />);
  const field = page.getByRole('searchbox');
  const input = field.element() as HTMLInputElement;
  const clear = page.getByRole('button', { name: 'Clear search' });
  expect(clear.query()).toBeNull();

  await field.fill('alice');
  // The browser's own button would be at the end of the field.
  const { width, height, right, top } = input.getBoundingClientRect();
  // None of the field takes a tap for the button.
  expect(document.elementFromPoint(right - 1, top + height / 2)).toBe(input);
  await field.click({ position: { x: width - 10, y: height / 2 } });
  expect(input.value).toBe('alice');

  await clear.click();
  expect(input.value).toBe('');
  expect(clear.query()).toBeNull();
  // The next search can be typed right away.
  expect(document.activeElement).toBe(input);
});

it('searches on Enter, and does not clear', async () => {
  render(<Form />);
  await page.getByRole('searchbox').fill('alice');
  await userEvent.keyboard('{Enter}');
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect((page.getByRole('searchbox').element() as HTMLInputElement).value).toBe('alice');
});

it('keeps its size when the button shows', async () => {
  render(<Form />);
  const frame = page.getByRole('searchbox').element().parentElement!;
  const before = frame.getBoundingClientRect().toJSON();
  await page.getByRole('searchbox').fill('a search that is much longer than the field itself');
  expect(frame.getBoundingClientRect().toJSON()).toEqual(before);
  const clear = page.getByRole('button', { name: 'Clear search' }).element();
  expect(clear.getBoundingClientRect().right).toBeLessThan(before.right);
});
