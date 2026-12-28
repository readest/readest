/** A description under a settings row was cut off after one line on a small screen (#9814). */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));

import '@/styles/globals.css';
import NavigationRow from '@/components/settings/primitives/NavigationRow';
import SettingsRow from '@/components/settings/primitives/SettingsRow';
import { PiTranslate } from 'react-icons/pi';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
});

const hint = 'Show a short native-language hint above difficult words.';
const address = `https://${'long-server-name.'.repeat(2)}example.com`;

describe.each(['ltr', 'rtl'])('on a small screen (%s)', (dir) => {
  it.each([
    [
      'a navigation row',
      hint,
      <NavigationRow
        key='n'
        icon={PiTranslate}
        title='Word Lens'
        status={hint}
        onClick={() => {}}
      />,
    ],
    [
      'a navigation row with an address',
      address,
      <NavigationRow key='a' title='Server' status={address} onClick={() => {}} />,
    ],
    [
      'a row with a switch',
      hint,
      <SettingsRow key='s' label='Word Lens' description={hint}>
        <input type='checkbox' className='toggle' />
      </SettingsRow>,
    ],
  ])('%s shows its whole description', async (_name, text, row) => {
    await page.viewport(340, 600);
    document.documentElement.dir = dir;
    render(<div className='settings-content px-4'>{row}</div>);
    const el = screen.getByText(text);
    expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth);
    expect(el.scrollHeight).toBeLessThanOrEqual(el.clientHeight + 1);
  });
});
