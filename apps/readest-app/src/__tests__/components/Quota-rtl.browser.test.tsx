import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));

import '@/styles/globals.css';
import Quota from '@/components/Quota';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
});

// An RTL line put the unit first and the total before what was used: "GB 20 / 0.11".
it.each(['ltr', 'rtl'])('reads a quota as used / total unit in a %s UI', (dir) => {
  document.documentElement.dir = dir;
  render(<Quota quotas={[{ name: 'Storage', tooltip: '', used: 3, total: 20, unit: 'GB' }]} />);
  const value = screen.getByText(/GB/);
  const left = (text: string) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const at = (walker.currentNode as Text).data.indexOf(text);
      if (at < 0) continue;
      range.setStart(walker.currentNode, at);
      range.setEnd(walker.currentNode, at + text.length);
      return range.getBoundingClientRect().left;
    }
    throw new Error(`no ${text}`);
  };
  expect(left('3')).toBeLessThan(left('20'));
  expect(left('20')).toBeLessThan(left('GB'));
});
