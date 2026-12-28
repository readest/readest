import { afterEach, expect, test, vi } from 'vitest';
import { hasVisibleFocus } from '@/utils/tabFocus';

afterEach(() => vi.restoreAllMocks());

test('focus counts as from the keyboard only where the engine says so', () => {
  const matches = vi.spyOn(Element.prototype, 'matches');
  matches.mockReturnValue(true);
  expect(hasVisibleFocus(document.body)).toBe(true);
  matches.mockReturnValue(false);
  expect(hasVisibleFocus(document.body)).toBe(false);
  expect(hasVisibleFocus(null)).toBe(false);
});

// Safari before 15.4 throws on a selector it doesn't know.
test('an engine without :focus-visible says no', () => {
  vi.spyOn(Element.prototype, 'matches').mockImplementation(() => {
    throw new DOMException('not a valid selector', 'SyntaxError');
  });
  expect(hasVisibleFocus(document.body)).toBe(false);
});
