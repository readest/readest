import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ErrorPage from '@/app/error';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/utils/error', () => ({ handleGlobalError: vi.fn() }));
vi.mock('posthog-js', () => ({ default: { captureException: vi.fn() } }));
await import('@/styles/globals.css');
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
});

describe('the error page', () => {
  // An e-ink screen redraws the sign for as long as it pulses.
  it.each([
    [false, 1],
    [true, 0],
  ])('pulses its sign, but not on e-ink (%s)', (eink, animations) => {
    if (eink) document.documentElement.setAttribute('data-eink', 'true');
    render(<ErrorPage error={new Error('failed')} reset={vi.fn()} />);
    expect(screen.getByText('⚠️').getAnimations()).toHaveLength(animations);
  });
});
